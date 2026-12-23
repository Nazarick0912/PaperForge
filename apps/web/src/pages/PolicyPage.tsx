import { ArrowLeft, ArrowRight, ArrowUp } from "lucide-react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { Link, useLocation } from "react-router";

import { PageHeader } from "../components/studio";
import { Wordmark } from "../components/Wordmark";
import { useAuth } from "../features/auth";
import { privacy, terms } from "./policies";

export function TermsPage() {
  return <PolicyPage policy={terms} />;
}

export function PrivacyPage() {
  return <PolicyPage policy={privacy} />;
}

function PolicyPage({ policy }: { policy: typeof terms }) {
  const { user } = useAuth();
  const { state, hash, key } = useLocation();
  const main = useRef<HTMLElement>(null);
  const isTerms = policy === terms;
  const register = state?.register === true;
  const { title, introduction, sections } = policy;

  useEffect(() => {
    const previous = document.title;
    document.title = title + " · PaperForge";
    return () => {
      document.title = previous;
    };
  }, [title]);

  useLayoutEffect(() => {
    const target = sections.some(({ id }) => hash === "#" + id)
      ? document.getElementById(hash.slice(1))
      : null;
    (target ?? main.current)?.focus({ preventScroll: true });
    if (target) target.scrollIntoView();
    else document.documentElement.scrollTop = 0;
  }, [hash, key, sections]);

  const contents = (
    <ol className="space-y-1">
      {sections.map(({ id, heading }) => (
        <li key={id}>
          <Link
            to={"#" + id}
            state={state}
            aria-current={hash === "#" + id ? "location" : undefined}
            className="block rounded-ed-control px-3 py-2 text-ed-ink-2 hover:bg-ed-sunken aria-current:bg-ed-accent-soft aria-current:font-medium aria-current:text-ed-accent"
          >
            {heading}
          </Link>
        </li>
      ))}
    </ol>
  );

  return (
    <div className="ed-root min-h-dvh bg-ed-canvas">
      <header className="bg-ed-board text-white print:hidden">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-3 sm:px-8">
          <Wordmark />
          <Link
            to={user ? "/" : register ? "/register" : "/login"}
            state={user ? null : state?.auth}
            className="flex items-center gap-2 rounded py-2 font-medium underline-offset-4 hover:underline"
          >
            <ArrowLeft size={16} aria-hidden="true" />
            {user ? "Back to dashboard" : register ? "Back to registration" : "Back to sign in"}
          </Link>
        </div>
      </header>
      <main
        ref={main}
        tabIndex={-1}
        aria-label={title}
        className="mx-auto max-w-6xl px-4 py-6 focus-visible:outline-none sm:px-8 sm:py-10 lg:grid lg:grid-cols-[15rem_1fr] lg:items-start lg:gap-10 print:block"
      >
        <nav
          aria-label="On this page"
          className="mb-5 lg:sticky lg:top-8 lg:max-h-[calc(100dvh-4rem)] lg:overflow-y-auto lg:p-1 print:hidden"
        >
          <div className="hidden lg:block">
            <p className="mb-3 px-3 text-sm font-semibold">On this page</p>
            {contents}
          </div>
          <details className="rounded-ed-panel border border-ed-line bg-ed-surface p-1 lg:hidden">
            <summary className="cursor-pointer rounded-ed-control px-3 py-2.5 font-medium text-ed-accent">
              On this page
            </summary>
            {contents}
          </details>
        </nav>
        <article className="rounded-ed-panel border border-ed-line bg-ed-surface px-5 py-7 sm:p-10 print:border-0 print:p-0">
          <PageHeader title={title} />
          <p className="mt-2 text-[13px] text-ed-ink-2">
            Last updated <time dateTime="2026-12-23">23 December 2026</time>
          </p>
          <p className="mt-6 border-b border-ed-line pb-6 text-base leading-7 text-ed-ink-2">
            {introduction}
          </p>
          {sections.map(({ id, heading, paragraphs }) => (
            <section key={id} className="mt-8 space-y-3">
              <h2
                id={id}
                tabIndex={-1}
                className="scroll-mt-6 text-xl font-semibold tracking-tight"
              >
                {heading}
              </h2>
              {paragraphs.map((text) => (
                <p key={text} className="text-base leading-7 text-ed-ink-2">
                  {text}
                </p>
              ))}
            </section>
          ))}
          <footer className="mt-8 flex flex-wrap justify-between gap-4 border-t border-ed-line pt-5 font-medium text-ed-accent print:hidden">
            <Link to="#" state={state} className="flex items-center gap-2 py-2 hover:underline">
              <ArrowUp size={16} aria-hidden="true" />
              Back to top
            </Link>
            <Link
              to={isTerms ? "/privacy" : "/terms"}
              state={state}
              className="flex items-center gap-2 py-2 hover:underline"
            >
              {isTerms ? privacy.title : terms.title}
              <ArrowRight size={16} aria-hidden="true" />
            </Link>
          </footer>
        </article>
      </main>
    </div>
  );
}
