import React, { useEffect, useRef, useState } from "react";
import { formatUnits } from "ethers";
import { encodeToAddress } from "@ckb-lumos/helpers";
import { predefined } from "@ckb-lumos/config-manager";
import { current } from "./wallet";
import {
  LEGACY_OMNI,
  OMNI,
  transferTokens,
  verifyLegacyMigrationQuote,
  verifyWalletSignature,
} from "./verify";
import type {
  BuildRequest,
  Config,
  Quote,
  Wallet,
  WalletHistory,
  WalletInventory,
} from "./types";

type WalletConfig = Omit<Config, "plan_manifest" | "snapshot_root">;

const short = (s: string) => `${s.slice(0, 10)}…${s.slice(-8)}`;
const previewHex = (hex: string) => {
  if (hex.length <= 66) return hex;
  const byteLen = Math.floor(Math.max(0, hex.length - 2) / 2);
  return `${hex.slice(0, 66)}… (${byteLen} bytes)`;
};
const display = (s: string, d: number | null) =>
  d == null ? `${s} raw units` : formatUnits(BigInt(s), d);
const explorerTx = (hash: string) =>
  `https://explorer.nervos.org/transaction/${hash}`;
const historyKey = (owner: string) => `omnilock-legacy-mainnet:pending:${owner}`;
const legacyOmni = (eth: string) =>
  encodeToAddress(
    { codeHash: LEGACY_OMNI, hashType: "type", args: `0x01${eth.slice(2)}00` },
    { config: predefined.LINA },
  );
const standardOmni = (eth: string) =>
  encodeToAddress(
    { codeHash: OMNI, hashType: "type", args: `0x01${eth.slice(2)}00` },
    { config: predefined.LINA },
  );

async function api<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(`/api/wallet/${path}`, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data: Record<string, unknown> | undefined;
  try {
    const parsed = await r.json();
    if (parsed && typeof parsed === "object")
      data = parsed as Record<string, unknown>;
  } catch {
    data = undefined;
  }
  if (!r.ok || !data || data.error)
    throw Object.assign(
      Error(
        (typeof data?.error === "string" && data.error) ||
          (r.ok
            ? "Invalid server response. Refresh and try again."
            : `Request failed (HTTP ${r.status}). Refresh and try again.`),
      ),
      {
        notSubmitted: data?.broadcast_attempted === false,
      },
    );
  return data as T;
}

export function LegacyMigration({
  config,
  wallet,
  address,
  chainVersion,
  onConnect,
  onBack,
}: {
  config?: WalletConfig;
  wallet?: Wallet;
  address: string;
  chainVersion: number;
  onConnect: () => void;
  onBack: () => void;
}) {
  const [inventory, setInventory] = useState<WalletInventory>();
  const [history, setHistory] = useState<WalletHistory>();
  const [historyError, setHistoryError] = useState("");
  const [quote, setQuote] = useState<Quote>();
  const [request, setRequest] = useState<BuildRequest>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [tx, setTx] = useState("");
  const [txStatus, setTxStatus] = useState("");
  const generation = useRef(0),
    submitting = useRef(false),
    loadingMore = useRef(false),
    alive = useRef(true);

  const legacyAddress = address ? legacyOmni(address) : "";
  const targetAddress = address ? standardOmni(address) : "";
  const context =
    config && inventory ? { ...config, assets: inventory.assets } : config;
  const pending = [
    "submitted",
    "pending",
    "proposed",
    "checking",
    "status unavailable",
  ].includes(txStatus);

  function clearReview() {
    setQuote(undefined);
    setRequest(undefined);
  }

  function clearAccount() {
    generation.current++;
    loadingMore.current = false;
    setInventory(undefined);
    setHistory(undefined);
    clearReview();
    setError("");
    setHistoryError("");
    setBusy("");
    setTx("");
    setTxStatus("");
  }

  async function load(a: string, g = generation.current) {
    const valid = () => alive.current && g === generation.current;
    await Promise.all([
      api<WalletInventory>(`legacy/account/${a}`)
        .then((v) => {
          if (
            v.address !== a ||
            v.omnilock_address !== legacyOmni(a) ||
            (v.destination_omnilock_address &&
              v.destination_omnilock_address !== standardOmni(a))
          )
            throw Error(
              "Legacy wallet address mismatch. Refresh before migrating.",
            );
          if (valid()) setInventory(v);
        })
        .catch((e) => {
          if (valid()) setError(e.message);
        }),
      api<WalletHistory>(`legacy/transactions/${a}`)
        .then((v) => {
          if (valid()) {
            setHistory(v);
            setHistoryError("");
          }
        })
        .catch((e) => {
          if (valid()) setHistoryError(e.message);
        }),
    ]);
  }

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      generation.current++;
    };
  }, []);

  useEffect(() => {
    clearAccount();
    if (!address) return;
    try {
      const hash = localStorage.getItem(historyKey(address));
      if (hash && /^0x[\da-f]{64}$/.test(hash)) {
        setTx(hash);
        setTxStatus("checking");
      }
    } catch {}
    void load(address);
  }, [address, chainVersion]);

  useEffect(() => {
    if (!tx || !address) return;
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    const stop = () => {
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
    };
    const check = async () => {
      try {
        const r = await api<{ status: string | null }>(`transaction/${tx}`);
        if (cancelled || !alive.current) return;
        const status = r.status ?? "status unavailable";
        setTxStatus(status);
        if (status === "committed" || status === "rejected") {
          stop();
          try {
            if (localStorage.getItem(historyKey(address)) === tx)
              localStorage.removeItem(historyKey(address));
          } catch {}
          if (status === "committed") {
            clearReview();
            await load(address, generation.current);
          }
        }
      } catch {
        if (!cancelled && alive.current) setTxStatus("status unavailable");
      }
    };
    timer = setInterval(() => void check(), 10000);
    void check();
    return () => {
      cancelled = true;
      stop();
    };
  }, [tx, address, chainVersion]);

  async function refresh() {
    if (!address) return;
    const g = ++generation.current;
    loadingMore.current = false;
    clearReview();
    setError("");
    setBusy("Refreshing legacy assets…");
    await load(address, g);
    if (g === generation.current) setBusy("");
  }

  async function moreTransactions() {
    if (!history?.more || loadingMore.current) return;
    const g = generation.current;
    loadingMore.current = true;
    try {
      const page = await api<WalletHistory>(
        `legacy/transactions/${address}?cursor=${encodeURIComponent(history.last_cursor)}`,
      );
      if (g === generation.current)
        setHistory((old) =>
          old
            ? {
                ...page,
                transactions: [
                  ...old.transactions,
                  ...page.transactions.filter(
                    (t) =>
                      !old.transactions.some((x) => x.tx_hash === t.tx_hash),
                  ),
                ],
              }
            : page,
        );
    } catch (e) {
      if (g === generation.current) setHistoryError((e as Error).message);
    } finally {
      if (g === generation.current) loadingMore.current = false;
    }
  }

  async function review() {
    if (!wallet || !context || !inventory || pending) return;
    const g = generation.current;
    clearReview();
    setError("");
    setBusy("Preparing migration transaction…");
    try {
      if ((await current(wallet.provider)) !== address)
        throw Error("Wallet changed. Connect again.");
      const expectedTarget = standardOmni(address);
      const r: BuildRequest = {
        address,
        destination: expectedTarget,
        inputs: inventory.cells.map((c) => c.out_point),
      };
      const q = await api<Quote>("legacy/prepare", r);
      verifyLegacyMigrationQuote(q, r, context);
      if (g === generation.current) {
        setQuote(q);
        setRequest(r);
      }
    } catch (e) {
      if (g === generation.current) setError((e as Error).message);
    } finally {
      if (g === generation.current) setBusy("");
    }
  }

  async function migrate() {
    if (
      !wallet ||
      !quote ||
      !request ||
      !context ||
      submitting.current ||
      pending
    )
      return;
    const g = generation.current,
      q = quote,
      r = request,
      w = wallet;
    let attempted = false;
    submitting.current = true;
    setError("");
    setBusy("Confirm the signature in your ETH wallet…");
    try {
      verifyLegacyMigrationQuote(q, r, context);
      if ((await current(w.provider)) !== r.address || g !== generation.current)
        throw Error("Wallet changed. Review again.");
      const signature = await w.provider.request({
        method: "personal_sign",
        params: [q.signing_message, r.address],
      });
      if ((await current(w.provider)) !== r.address || g !== generation.current)
        throw Error("Wallet changed while signing. Nothing was submitted.");
      if (typeof signature !== "string")
        throw Error("Invalid wallet signature.");
      verifyWalletSignature(q.signing_message, signature, r.address);
      try {
        localStorage.setItem(historyKey(r.address), q.transaction_hash);
      } catch {}
      attempted = true;
      setTx(q.transaction_hash);
      setTxStatus("submitted");
      clearReview();
      setBusy("Validating and submitting migration on CKB…");
      const result = await api<{ transaction_hash: string }>("legacy/submit", {
        request: r,
        transaction_hash: q.transaction_hash,
        signing_message: q.signing_message,
        signature,
      });
      if (result.transaction_hash !== q.transaction_hash)
        throw Error(
          "Unexpected transaction hash. Check the reviewed transaction on Explorer.",
        );
    } catch (e) {
      const notSubmitted = (e as Error & { notSubmitted?: boolean })
        .notSubmitted;
      if (attempted && notSubmitted) {
        try {
          if (
            localStorage.getItem(historyKey(r.address)) === q.transaction_hash
          )
            localStorage.removeItem(historyKey(r.address));
        } catch {}
      }
      if (g === generation.current) {
        setError((e as Error).message);
        if (attempted && notSubmitted) {
          setTx("");
          setTxStatus("");
        } else if (attempted) setTxStatus("checking");
      }
    } finally {
      submitting.current = false;
      if (g === generation.current) setBusy("");
    }
  }

  return (
    <>
      <section className="intro">
        <div className="eyebrow">LEGACY OMNILOCK V1 → STANDARD OMNILOCK V2</div>
        <h1>Migrate your legacy CKB assets</h1>
        <p>
          Earlier Godwoken v0 withdrawals landed on Legacy OmniLock v1 (
          <code>0x9f3aeaf2…</code>). Move them directly to your new Standard
          OmniLock v2 address (<code>0x9b819793…</code>) controlled by the same
          ETH key.
        </p>
      </section>
      {error && (
        <div className="alert" role="alert">
          {error}
        </div>
      )}
      {busy && (
        <div className="progress" role="status">
          <span className="spinner" />
          {busy}
        </div>
      )}
      {address && (
        <section className="card receive-card">
          <h2>Migration addresses (same ETH key)</h2>
          <div className="migration-address-grid">
            <div>
              <p className="field-help">From · Legacy OmniLock v1</p>
              <p className="holding-address">{legacyAddress}</p>
              <div className="receive-actions">
                <button
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(legacyAddress)
                      .catch(() =>
                        setError("Select and copy the legacy address above."),
                      )
                  }
                >
                  Copy legacy address
                </button>
                <a
                  href={`https://explorer.nervos.org/address/${legacyAddress}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  View legacy address on Explorer ↗
                </a>
              </div>
            </div>
            <div>
              <p className="field-help">
                To · Standard OmniLock v2 (locked destination)
              </p>
              <p className="holding-address">{targetAddress}</p>
              <div className="receive-actions">
                <button
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(targetAddress)
                      .catch(() =>
                        setError("Select and copy the destination address above."),
                      )
                  }
                >
                  Copy new address
                </button>
                <a
                  href={`https://explorer.nervos.org/address/${targetAddress}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  View new address on Explorer ↗
                </a>
              </div>
            </div>
          </div>
          <p>
            This tool only migrates from your Legacy OmniLock v1 address to your
            own Standard OmniLock v2 address. Custom destinations are disabled
            for safety.
          </p>
        </section>
      )}
      <div className="workspace">
        <section className="card assets-card">
          <div className="card-heading">
            <h2>Legacy OmniLock v1 assets</h2>
            {address && (
              <button
                className="text-button"
                disabled={!!busy}
                onClick={() => void refresh()}
              >
                Refresh
              </button>
            )}
          </div>
          {!address ? (
            <div className="empty">
              <h3>Connect your ETH wallet</h3>
              <p>
                We will check your Legacy OmniLock v1 balance automatically.
              </p>
              <button
                className="primary"
                disabled={!config}
                onClick={onConnect}
              >
                Connect ETH wallet
              </button>
            </div>
          ) : !inventory ? (
            <div className="empty">
              <p>Loading legacy mainnet balances…</p>
            </div>
          ) : (
            <>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Asset</th>
                      <th>On-chain balance</th>
                      <th>Migratable</th>
                    </tr>
                  </thead>
                  <tbody>
                    {inventory.assets.map((a) => (
                      <tr key={a.asset_id}>
                        <td>
                          <strong>
                            {a.symbol ?? `sUDT ${short(a.type_hash)}`}
                          </strong>
                          {a.asset_id !== 1 && (
                            <small>
                              <a
                                href={`https://explorer.nervos.org/sudt/${a.type_hash}`}
                                target="_blank"
                                rel="noreferrer"
                              >
                                Token details ↗
                              </a>
                            </small>
                          )}
                        </td>
                        <td>
                          {display(
                            inventory.balances.find(
                              (b) => b.asset_id === a.asset_id,
                            )?.raw ?? "0",
                            a.l1_decimals,
                          )}
                        </td>
                        <td>
                          {display(
                            inventory.transferable.find(
                              (b) => b.asset_id === a.asset_id,
                            )?.raw ?? "0",
                            a.l1_decimals,
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!inventory.cells.length &&
                !inventory.other_cells.length &&
                !inventory.confirming_cells && (
                <p className="inline-note">
                  No Legacy OmniLock v1 assets found for this ETH wallet.{" "}
                  <button className="text-button" onClick={onBack}>
                    Return to Refund Wallet →
                  </button>
                </p>
              )}
              <p className="table-note">
                CKB includes capacity held in token cells. Standard sUDTs with
                unknown metadata are shown in exact raw units.
              </p>
              {inventory.more_batches && (
                <p className="inline-note">
                  This migration uses the next 64 cells. Refresh after
                  confirmation to migrate the rest.
                </p>
              )}
              {inventory.confirming_cells > 0 && (
                <p className="inline-note">
                  {inventory.confirming_cells} cells await{" "}
                  {inventory.confirmations_required} confirmation(s).
                </p>
              )}
              {inventory.other_cells.length > 0 && (
                <details>
                  <summary>
                    Other legacy on-chain assets ({inventory.other_cells.length}{" "}
                    cells)
                  </summary>
                  <p>
                    These non-sUDT cells are skipped so they are never burned or
                    broken. Their CKB capacity is included above and requires
                    asset-specific tools.
                  </p>
                  {inventory.other_cells.map((c) => (
                    <p key={`${c.out_point.tx_hash}:${c.out_point.index}`}>
                      <a
                        href={explorerTx(c.out_point.tx_hash)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {short(c.output.type?.code_hash ?? c.out_point.tx_hash)}{" "}
                        · cell {c.out_point.index} ↗
                      </a>
                      <code className="holding-address">
                        {previewHex(c.output_data)}
                      </code>
                    </p>
                  ))}
                </details>
              )}
            </>
          )}
        </section>
        <aside className="card transfer-card">
          <h2>Migrate to OmniLock v2</h2>
          <p>
            Moves all supported assets in this batch from your Legacy OmniLock
            v1 address to your Standard OmniLock v2 address.
          </p>
          <label htmlFor="legacy-destination">
            Destination (fixed to your OmniLock v2)
          </label>
          <textarea
            id="legacy-destination"
            readOnly
            spellCheck={false}
            value={targetAddress}
            placeholder="Connect your ETH wallet…"
          />
          <p className="field-help">
            Cannot be changed. Only your connected ETH key controls this address.
          </p>
          <div className="transfer-facts">
            <div>
              <span>Cells in batch</span>
              <strong>{inventory?.cells.length ?? 0}</strong>
            </div>
            <div>
              <span>Network fee</span>
              <strong>
                {quote
                  ? `${display(quote.fee_shannons, 8)} CKB`
                  : "Shown before signing"}
              </strong>
            </div>
            <div>
              <span>Service fee</span>
              <strong>0 CKB</strong>
            </div>
          </div>
          {!quote ? (
            <button
              className="primary full"
              disabled={!inventory?.cells.length || !!busy || pending}
              onClick={() => void review()}
            >
              Review migration →
            </button>
          ) : (
            <div className="review">
              <h3>Review before signing</h3>
              <p className="recipient">{quote.destination}</p>
              <p>
                Inputs: <strong>{quote.input_cells.length}</strong> legacy cell(s)
              </p>
              <p>
                CKB received:{" "}
                <strong>{display(quote.received_capacity_shannons, 8)}</strong>
              </p>
              {context &&
                transferTokens(quote, context).map((t) => (
                  <p key={t.asset.asset_id}>
                    {t.asset.symbol ?? `sUDT ${short(t.asset.type_hash)}`}:{" "}
                    <strong>{display(t.raw, t.asset.l1_decimals)}</strong>
                  </p>
                ))}
              <p>Network fee: {display(quote.fee_shannons, 8)} CKB</p>
              <p className="recipient">Tx: {short(quote.transaction_hash)}</p>
              <button
                className="primary full"
                disabled={!!busy || !config?.broadcast_enabled || pending}
                onClick={() => void migrate()}
              >
                Sign & migrate
              </button>
              <button
                className="text-button full"
                disabled={!!busy}
                onClick={clearReview}
              >
                Cancel
              </button>
            </div>
          )}
          {config && !config.broadcast_enabled && (
            <p className="operator-note">
              Submission is disabled on this service.
            </p>
          )}
          {tx && (
            <div className="receipt" role="status">
              <strong>Migration transaction: {txStatus}</strong>
              <p>
                <a href={explorerTx(tx)} target="_blank" rel="noreferrer">
                  {short(tx)} · View on Explorer ↗
                </a>
              </p>
              <p>Check this transaction before migrating again.</p>
              {["committed", "rejected"].includes(txStatus) && (
                <button
                  onClick={() => {
                    try {
                      localStorage.removeItem(historyKey(address));
                    } catch {}
                    setTx("");
                    setTxStatus("");
                    void refresh();
                  }}
                >
                  Done
                </button>
              )}
              {["status unavailable", "unknown"].includes(txStatus) && (
                <>
                  <p>
                    Check Explorer first to confirm this transaction is not
                    pending or committed before dismissing.
                  </p>
                  <button
                    onClick={() => {
                      try {
                        localStorage.removeItem(historyKey(address));
                      } catch {}
                      setTx("");
                      setTxStatus("");
                      void refresh();
                    }}
                  >
                    Dismiss pending tx
                  </button>
                </>
              )}
            </div>
          )}
        </aside>
      </div>
      {address && (
        <section className="card transactions-card">
          <div className="card-heading">
            <h2>Legacy OmniLock v1 transactions</h2>
            <a
              href={`https://explorer.nervos.org/address/${legacyAddress}`}
              target="_blank"
              rel="noreferrer"
            >
              View all on Nervos Explorer ↗
            </a>
          </div>
          {historyError && (
            <p role="alert">Could not load transactions: {historyError}</p>
          )}
          {history && !history.transactions.length && (
            <p>No confirmed transactions on Legacy OmniLock v1.</p>
          )}
          {history?.transactions.map((t) => (
            <div className="transaction-row" key={t.tx_hash}>
              <a
                href={explorerTx(t.tx_hash)}
                target="_blank"
                rel="noreferrer"
              >
                {short(t.tx_hash)} ↗
              </a>
              <span>
                {t.cells.some((c) => c[0] === "input")
                  ? "Sent / migrated"
                  : "Received"}
              </span>
              <span>Block {BigInt(t.block_number).toString()}</span>
            </div>
          ))}
          {history?.more && (
            <button onClick={() => void moreTransactions()}>
              Load more transactions
            </button>
          )}
        </section>
      )}
    </>
  );
}
