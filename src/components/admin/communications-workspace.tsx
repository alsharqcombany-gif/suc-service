import { DashboardHeader } from "@/components/layout/dashboard-header";
import type { Messages } from "@/i18n/types";

type Props = Readonly<{ messages: Messages }>;

export function CommunicationsWorkspace({ messages }: Props) {
  const copy = messages.communicationsPage;

  return (
    <>
      <DashboardHeader
        title={messages.navigation.adminPages.communications}
        description={copy.description}
        messages={messages}
        showControls={false}
        showHeaderImage={false}
        action={<span className="status tone-neutral">{copy.sourcePending}</span>}
      />
      <section className="communications-layout" aria-label={copy.title}>
        <aside className="panel communications-list-panel" aria-labelledby="communications-list-title">
          <header className="panel-head">
            <div className="panel-title">
              <h2 id="communications-list-title">{copy.title}</h2>
              <p>{copy.listDescription}</p>
            </div>
            <span className="status tone-brand communications-count" aria-label={copy.conversationCount.replace("{count}", "0")}>0</span>
          </header>
          <div className="communications-search-wrap">
            <label className="search-control communications-search">
              <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m16 16 4 4" /></svg>
              <span className="sr-only">{copy.searchLabel}</span>
              <input type="search" placeholder={copy.searchPlaceholder} disabled />
            </label>
          </div>
          <div className="empty-state centered communications-list-empty">
            <strong>{copy.noConversationsTitle}</strong>
            <p>{copy.noConversationsDescription}</p>
          </div>
        </aside>

        <section className="panel communications-thread-panel" aria-labelledby="communications-thread-title">
          <header className="panel-head communications-thread-head">
            <div className="panel-title">
              <h2 id="communications-thread-title">{copy.threadTitle}</h2>
              <p>{copy.threadDescription}</p>
            </div>
          </header>
          <div className="communications-thread-empty" role="status">
            <span className="communications-empty-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24"><path d="M20 11.5a7.5 7.5 0 0 1-8 7.5 8.8 8.8 0 0 1-3.5-.7L4 20l1.2-3.5A7.2 7.2 0 0 1 4 12a7.5 7.5 0 0 1 8-7.5 7.5 7.5 0 0 1 8 7Z" /><path d="M8 12h.01M12 12h.01M16 12h.01" /></svg>
            </span>
            <strong>{copy.noThreadTitle}</strong>
            <p>{copy.noThreadDescription}</p>
          </div>
          <div className="communications-composer" role="group" aria-label={copy.composerLabel}>
            <input className="input" type="text" placeholder={copy.composerPlaceholder} disabled aria-label={copy.composerLabel} />
            <button className="btn primary communications-send" type="button" disabled aria-label={copy.sendMessage} title={copy.sendMessage}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 12 16-8-5 16-3-6-8-2Z" /><path d="m12 14 4-5" /></svg>
            </button>
          </div>
        </section>
      </section>
    </>
  );
}
