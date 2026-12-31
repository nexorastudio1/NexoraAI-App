import { useEffect, useState, type FormEvent } from "react";
import { BackIcon, UserIcon } from "../components/Icons";
import {
  loadAdminAccountDetail,
  loadAdminOverview,
  searchAdminAccounts,
  setAccountStatus,
  verifyAdminAccess,
  type ActivityItem,
  type AdminAIUsage,
  type AdminAccount,
  type AdminStats,
  type SearchHistoryItem,
} from "./api";

type AccessState = "checking" | "allowed" | "denied" | "error";
const EMPTY_STATS: AdminStats = {
  totalAccounts: 0, verifiedAccounts: 0, unverifiedAccounts: 0,
  activeAccounts: 0, suspendedAccounts: 0, totalLogins: 0,
  totalConversations: 0, totalMessages: 0, totalGeneratedImages: 0,
  totalTemporaryChats: 0,
  createdLast30Days: 0, loggedInLast30Days: 0,
};

function formatDate(value: string | null) {
  if (!value) return "Never";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Unknown" : date.toLocaleString();
}

function formatDuration(value: number) {
  if (!Number.isFinite(value) || value <= 0) return "—";
  return value < 1000 ? `${Math.round(value)} ms` : `${(value / 1000).toFixed(1)} s`;
}

function AccessMessage({ title, body }: { title: string; body: string }) {
  return (
    <main className="min-h-dvh bg-base-900 text-base-50 flex items-center justify-center p-4">
      <section className="w-full max-w-lg rounded-3xl border border-white/10 bg-surface p-7 sm:p-9 shadow-card">
        <div className="flex items-center gap-3 mb-7">
          <img src="/logo-mark.png" alt="" className="h-9 w-9 object-contain" />
          <span className="font-display font-semibold tracking-wide">NEXORA <span className="text-base-50/45">ADMIN</span></span>
        </div>
        <h1 className="font-display text-2xl font-semibold">{title}</h1>
        <p className="mt-3 text-sm leading-6 text-base-50/60">{body}</p>
        <a href="/" className="mt-6 inline-flex items-center gap-2 rounded-xl bg-surface-light px-4 py-2.5 text-sm text-base-50/80 hover:bg-surface-lighter">
          <BackIcon width={16} height={16} /> Back to Nexora
        </a>
      </section>
    </main>
  );
}

function Metric({ label, value, detail }: { label: string; value: number; detail?: string }) {
  const displayValue = Number.isFinite(value) ? value : 0;
  return (
    <div className="min-w-0 rounded-2xl border border-white/[0.08] bg-surface p-4 sm:p-5">
      <p className="text-xs uppercase tracking-wide text-base-50/45">{label}</p>
      <p className="mt-2 font-display text-2xl font-semibold text-base-50">{displayValue.toLocaleString()}</p>
      {detail && <p className="mt-1 text-xs text-base-50/40">{detail}</p>}
    </div>
  );
}

function ActivityList({ items }: { items: ActivityItem[] }) {
  if (items.length === 0) return <p className="text-sm text-base-50/40 py-5">No activity recorded yet.</p>;
  return (
    <ul className="divide-y divide-white/[0.06]">
      {items.map((item) => (
        <li key={item.id} className="py-3 flex items-start justify-between gap-3">
          <span className="text-sm text-base-50/80">{item.activity_type.replace(/_/g, " ")}</span>
          <time className="shrink-0 text-xs text-base-50/40">{formatDate(item.created_at)}</time>
        </li>
      ))}
    </ul>
  );
}

function SearchList({ items }: { items: SearchHistoryItem[] }) {
  if (items.length === 0) return <p className="text-sm text-base-50/40 py-5">No web searches recorded.</p>;
  return (
    <ul className="divide-y divide-white/[0.06]">
      {items.map((item) => (
        <li key={item.id} className="py-3">
          <p className="text-sm text-base-50/85 break-words">{item.query}</p>
          <div className="mt-1 flex justify-between gap-2 text-[11px] text-base-50/40">
            <span className="uppercase">{item.search_type}</span>
            <time>{formatDate(item.created_at)}</time>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function AdminPage() {
  const [access, setAccess] = useState<AccessState>("checking");
  const [error, setError] = useState("");
  const [stats, setStats] = useState<AdminStats>(EMPTY_STATS);
  const [aiUsage, setAiUsage] = useState<AdminAIUsage | null>(null);
  const [accounts, setAccounts] = useState<AdminAccount[]>([]);
  const [search, setSearch] = useState("");
  const [searchBusy, setSearchBusy] = useState(false);
  const [selected, setSelected] = useState<AdminAccount | null>(null);
  const [searchHistory, setSearchHistory] = useState<SearchHistoryItem[]>([]);
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [detailBusy, setDetailBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);

  useEffect(() => {
    let current = true;
    void verifyAdminAccess()
      .then(async () => {
        if (!current) return;
        setAccess("allowed");
        const overview = await loadAdminOverview();
        if (!current) return;
        setStats(overview.stats);
        setAccounts(overview.accounts);
        setAiUsage(overview.aiUsage);
      })
      .catch((loadError) => {
        if (!current) return;
        const message = loadError instanceof Error ? loadError.message : "Administrator access could not be verified.";
        setError(message);
        setAccess(/administrator access/i.test(message) ? "denied" : "error");
      });
    return () => { current = false; };
  }, []);

  const selectAccount = async (account: AdminAccount) => {
    setSelected(account);
    setDetailBusy(true);
    setSearchHistory([]);
    setActivity([]);
    setError("");
    try {
      const detail = await loadAdminAccountDetail(account.id);
      setSearchHistory(detail.searchHistory);
      setActivity(detail.activity);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Account details could not be loaded.");
    } finally {
      setDetailBusy(false);
    }
  };

  const submitSearch = async (event: FormEvent) => {
    event.preventDefault();
    setSearchBusy(true);
    setSelected(null);
    setError("");
    try {
      setAccounts(await searchAdminAccounts(search.trim()));
    } catch (searchError) {
      setError(searchError instanceof Error ? searchError.message : "Account search failed.");
    } finally {
      setSearchBusy(false);
    }
  };

  const toggleAccountStatus = async () => {
    if (!selected) return;
    const nextStatus = selected.account_status === "active" ? "suspended" : "active";
    if (!confirm(`${nextStatus === "suspended" ? "Suspend" : "Restore"} ${selected.email || selected.display_name || "this account"}?`)) return;
    setActionBusy(true);
    setError("");
    try {
      await setAccountStatus(selected.id, nextStatus);
      const [overview, updatedAccounts] = await Promise.all([loadAdminOverview(), searchAdminAccounts(search.trim())]);
      setStats(overview.stats);
      setAccounts(updatedAccounts);
      setAiUsage(overview.aiUsage);
      const updated = updatedAccounts.find((account) => account.id === selected.id);
      if (updated) await selectAccount(updated);
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : "The account could not be updated.");
    } finally {
      setActionBusy(false);
    }
  };

  if (access === "checking") return <AccessMessage title="Verifying administrator access" body="Nexora is checking your signed-in account with the backend before loading any account data." />;
  if (access === "denied") return <AccessMessage title="Administrator access required" body="This account has not been assigned the admin role. Ask an existing project owner to grant it securely in the Supabase SQL editor." />;
  if (access === "error") return <AccessMessage title="Admin dashboard unavailable" body={error || "The server could not verify administrator permissions. Check the backend and Supabase configuration, then try again."} />;

  return (
    <main className="min-h-dvh bg-base-900 text-base-50 px-4 py-5 sm:px-7 sm:py-7">
      <div className="mx-auto max-w-7xl">
        <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between mb-7">
          <div className="flex items-center gap-3 min-w-0">
            <img src="/logo-mark.png" alt="" className="h-10 w-10 object-contain" />
            <div>
              <p className="text-xs uppercase tracking-[0.16em] text-base-50/40">Nexora control center</p>
              <h1 className="font-display text-2xl font-semibold">Admin dashboard</h1>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="rounded-full border border-emerald-400/20 bg-emerald-400/10 px-3 py-1.5 text-xs text-emerald-300">Verified admin</span>
            <a href="/" className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-surface px-3 py-2 text-sm text-base-50/75 hover:text-base-50">
              <BackIcon width={16} height={16} /> App
            </a>
          </div>
        </header>

        {error && <div role="alert" className="mb-5 rounded-xl border border-red-400/20 bg-red-400/10 px-4 py-3 text-sm text-red-200">{error}</div>}

        <section className="mb-7 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
          <Metric label="Registered users" value={stats.totalAccounts} />
          <Metric label="Verified accounts" value={stats.verifiedAccounts} />
          <Metric label="Unverified accounts" value={stats.unverifiedAccounts} />
          <Metric label="Total logins" value={stats.totalLogins} detail="Recorded since activity logging was enabled" />
          <Metric label="Conversations" value={stats.totalConversations} />
          <Metric label="Messages" value={stats.totalMessages} />
          <Metric label="Generated images" value={stats.totalGeneratedImages} detail="Successful generations recorded by Nexora" />
          <Metric label="Temporary chat requests" value={stats.totalTemporaryChats} detail="Counted without storing temporary message content" />
          <Metric label="New registrations · 30 days" value={stats.createdLast30Days} />
          <Metric label="Active accounts" value={stats.activeAccounts} />
          <Metric label="Suspended accounts" value={stats.suspendedAccounts} />
          <Metric label="Logged in · 30 days" value={stats.loggedInLast30Days} />
        </section>

        <section className="mb-7 rounded-2xl border border-white/[0.08] bg-surface p-4 sm:p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h2 className="font-display text-lg font-semibold">AI usage and provider health</h2>
              <p className="mt-1 text-xs text-base-50/45">
                Counts are kept in backend memory and reset on restart. Provider quota is controlled by your plan.
              </p>
            </div>
            <a
              href="https://aistudio.google.com/rate-limit?timeRange=last-28-days"
              target="_blank"
              rel="noreferrer"
              className="shrink-0 text-xs text-ember hover:underline"
            >
              Check Gemini quota in AI Studio ↗
            </a>
          </div>
          {aiUsage ? (
            <>
              <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
                <Metric label="Provider requests" value={aiUsage.usage.requests} />
                <Metric label="Successful" value={aiUsage.usage.successfulRequests} />
                <Metric label="Failed" value={aiUsage.usage.failedRequests} />
                <Metric label="Rate-limit errors" value={aiUsage.usage.rateLimitErrors} />
                <Metric label="Input + output tokens" value={aiUsage.usage.inputTokens + aiUsage.usage.outputTokens} />
                <Metric label="Avg. response time" value={aiUsage.usage.averageResponseTimeMs} detail={formatDuration(aiUsage.usage.averageResponseTimeMs)} />
              </div>
              <p className="mt-3 text-xs leading-5 text-base-50/40">Active providers: {aiUsage.usage.activeProviders?.join(", ") || "None"}</p>
              <p className="mt-1 text-xs leading-5 text-base-50/40">{aiUsage.usage.quotaStatus}</p>
              <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-2">
                {aiUsage.providerStatus.map((provider) => {
                  const usage = aiUsage.usage.providers.find((item) => item.provider === provider.provider);
                  const gate = aiUsage.requestGates.find((item) => item.provider === provider.provider);
                  return (
                    <article key={provider.provider} className="rounded-xl border border-white/[0.07] bg-surface-light/50 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="font-medium capitalize text-base-50">{provider.provider}</h3>
                          <p className="mt-1 break-all font-mono text-[11px] text-base-50/40">{usage?.model || provider.model}</p>
                        </div>
                        <span className={`rounded-full px-2.5 py-1 text-[11px] ${provider.health === "healthy" ? "bg-emerald-400/10 text-emerald-300" : provider.health === "unknown" ? "bg-white/[0.06] text-base-50/50" : "bg-amber-400/10 text-amber-200"}`}>
                          {provider.health.replace(/-/g, " ")}
                        </span>
                      </div>
                      <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-xs text-base-50/55 sm:grid-cols-4">
                        <span>Successful <b className="text-base-50/80">{usage?.successfulRequests ?? 0}</b></span>
                        <span>Failed <b className="text-base-50/80">{usage?.failedRequests ?? 0}</b></span>
                        <span>429s <b className="text-base-50/80">{usage?.rateLimitErrors ?? 0}</b></span>
                        <span>Tokens <b className="text-base-50/80">{((usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0)).toLocaleString()}</b></span>
                        <span>Avg. response <b className="text-base-50/80">{formatDuration(usage?.averageResponseTimeMs ?? provider.averageFirstTokenMs ?? 0)}</b></span>
                      </div>
                      <p className="mt-2 text-[11px] text-base-50/45">Last success: {provider.lastSuccessAt ? new Date(provider.lastSuccessAt).toLocaleString() : usage?.lastSuccessfulAt ? new Date(usage.lastSuccessfulAt).toLocaleString() : "Never"}</p>
                      <p className="mt-2 text-[11px] text-base-50/35">
                        {gate?.requestsPerMinute ? `${gate.requestsPerMinute} requests/min configured` : "No local requests/min cap"}
                        {gate ? ` · ${gate.active} active · ${gate.queued} queued` : ""}
                        {provider.cooldownRemainingMs > 0 ? ` · cooldown ${Math.ceil(provider.cooldownRemainingMs / 1000)}s` : ""}
                        {provider.consecutiveFailures ? ` · ${provider.consecutiveFailures} consecutive failures` : ""}
                      </p>
                    </article>
                  );
                })}
                {aiUsage.providerStatus.length === 0 && <p className="text-sm text-base-50/45">No AI providers are configured on this backend.</p>}
              </div>
            </>
          ) : (
            <p className="mt-4 text-sm text-base-50/45">AI usage metrics could not be loaded.</p>
          )}
        </section>

        <div className="grid grid-cols-1 xl:grid-cols-[minmax(320px,0.85fr)_minmax(0,1.5fr)] gap-5">
          <section className="min-w-0 rounded-2xl border border-white/[0.08] bg-surface p-4 sm:p-5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-lg font-semibold">Accounts</h2>
                <p className="mt-1 text-xs text-base-50/40">Search by username, email, or display name.</p>
              </div>
              <UserIcon className="text-base-50/45" />
            </div>
            <form onSubmit={(event) => void submitSearch(event)} className="mt-4 flex gap-2">
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                maxLength={120}
                placeholder="Search accounts"
                aria-label="Search accounts by username or email"
                className="min-w-0 flex-1 rounded-xl border border-white/10 bg-surface-light px-3 py-2.5 text-sm text-base-50 outline-none focus:border-ember/50"
              />
              <button disabled={searchBusy} className="rounded-xl bg-ember px-4 py-2.5 text-sm font-medium text-onaccent disabled:opacity-50">{searchBusy ? "…" : "Search"}</button>
            </form>
            <div className="mt-4 max-h-[62dvh] overflow-y-auto">
              {accounts.length === 0 ? <p className="py-6 text-sm text-base-50/40">No accounts found.</p> : accounts.map((account) => (
                <button
                  type="button"
                  key={account.id}
                  onClick={() => void selectAccount(account)}
                  className={`w-full rounded-xl px-3 py-3 text-left transition-colors ${selected?.id === account.id ? "bg-white/[0.09]" : "hover:bg-white/[0.045]"}`}
                >
                  <span className="flex items-start justify-between gap-3">
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-base-50">{account.display_name || account.username || "Unnamed account"}</span>
                      <span className="mt-1 block truncate text-xs text-base-50/45">{account.email || (account.username ? `@${account.username}` : account.id)}</span>
                    </span>
                    <span className={`shrink-0 rounded-full px-2 py-1 text-[10px] ${account.account_status === "active" ? "bg-emerald-400/10 text-emerald-300" : "bg-red-400/10 text-red-300"}`}>{account.account_status}</span>
                  </span>
                  <span className="mt-2 block text-[11px] text-base-50/35">Joined {formatDate(account.created_at)}</span>
                </button>
              ))}
            </div>
          </section>

          <section className="min-w-0 space-y-5">
            {!selected ? (
              <div className="rounded-2xl border border-white/[0.08] bg-surface p-6 sm:p-8">
                <h2 className="font-display text-lg font-semibold">Account activity</h2>
                <p className="mt-2 text-sm leading-6 text-base-50/45">Select an account to view its sign-in activity and private search history.</p>
              </div>
            ) : (
              <>
                <div className="rounded-2xl border border-white/[0.08] bg-surface p-4 sm:p-5">
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <h2 className="font-display text-lg font-semibold break-words">{selected.display_name || "Unnamed account"}</h2>
                      <p className="mt-1 break-all text-sm text-base-50/60">{selected.email || "No email on account"}</p>
                      {selected.username && <p className="mt-1 text-xs text-base-50/40">@{selected.username}</p>}
                      <dl className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 text-xs">
                        <div><dt className="text-base-50/40">Created</dt><dd className="mt-1 text-base-50/75">{formatDate(selected.created_at)}</dd></div>
                        <div><dt className="text-base-50/40">Last login</dt><dd className="mt-1 text-base-50/75">{formatDate(selected.last_login_at)}</dd></div>
                        <div className="sm:col-span-2"><dt className="text-base-50/40">Account ID</dt><dd className="mt-1 break-all font-mono text-[11px] text-base-50/50">{selected.id}</dd></div>
                      </dl>
                    </div>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void toggleAccountStatus()}
                      className={`shrink-0 rounded-xl px-3 py-2.5 text-sm font-medium disabled:opacity-50 ${selected.account_status === "active" ? "bg-red-400/10 text-red-200 hover:bg-red-400/15" : "bg-emerald-400/10 text-emerald-200 hover:bg-emerald-400/15"}`}
                    >
                      {actionBusy ? "Updating…" : selected.account_status === "active" ? "Suspend account" : "Restore account"}
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-1 2xl:grid-cols-2 gap-5">
                  <section className="min-w-0 rounded-2xl border border-white/[0.08] bg-surface p-4 sm:p-5">
                    <h3 className="font-display font-semibold">Search history</h3>
                    {detailBusy ? <p className="py-5 text-sm text-base-50/40">Loading…</p> : <SearchList items={searchHistory} />}
                  </section>
                  <section className="min-w-0 rounded-2xl border border-white/[0.08] bg-surface p-4 sm:p-5">
                    <h3 className="font-display font-semibold">User activity</h3>
                    {detailBusy ? <p className="py-5 text-sm text-base-50/40">Loading…</p> : <ActivityList items={activity} />}
                  </section>
                </div>
              </>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
