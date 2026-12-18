import { useEffect, useState } from 'react';
import { BlogArtworkBanner, BlogArtworkThumb } from '../components/BlogArtwork';
import { BlogHeroGraph } from '../components/BlogHeroGraph';
import { navigateTo, PublicHeader } from '../components/PublicHeader';
import { WaitlistBox } from '../components/WaitlistBox';
import { BLOG_CATEGORIES, BLOG_POSTS, RESEARCH_SPECS, type BlogCategory } from '../data/blogPosts';

interface BlogPageProps {
  initialCategory?: 'All' | BlogCategory;
}

export function BlogPage({ initialCategory = 'All' }: BlogPageProps) {
  const [selectedCategory, setSelectedCategory] = useState<'All' | BlogCategory>(initialCategory);

  useEffect(() => {
    setSelectedCategory(initialCategory);
  }, [initialCategory]);

  useEffect(() => {
    document.title =
      selectedCategory === 'Research'
        ? 'yastr — Research & Systems Specs'
        : 'yastr — Dispatches & Engineering Blog';
  }, [selectedCategory]);

  const filteredPosts =
    selectedCategory === 'All'
      ? BLOG_POSTS
      : BLOG_POSTS.filter((p) => p.category === selectedCategory);

  const featuredPost =
    filteredPosts.find((p) => p.featured) ?? filteredPosts[0] ?? BLOG_POSTS[0]!;
  const listPosts = filteredPosts.filter((p) => p.slug !== featuredPost.slug);

  function handleSelectCategory(cat: 'All' | BlogCategory) {
    setSelectedCategory(cat);
    if (cat === 'Research' && window.location.pathname !== '/research') {
      navigateTo('/research');
    } else if (cat !== 'Research' && window.location.pathname === '/research') {
      navigateTo('/blog');
    }
  }

  return (
    <div className="yastr-landing mono-grid-bg min-h-[100dvh] flex flex-col text-white selection:bg-white selection:text-black">
      <PublicHeader activeSection={selectedCategory === 'Research' ? 'research' : 'blog'} />

      {/* ==================== HERO WITH QUIET LIVE WIREFRAME GRAPH ==================== */}
      <section className="relative border-b border-hairline/70 overflow-hidden">
        <BlogHeroGraph />
        <div
          className="pointer-events-none absolute inset-0 bg-gradient-to-b from-obsidian/30 via-transparent to-obsidian/85"
          aria-hidden="true"
        />

        <div className="relative z-10 w-full max-w-[1440px] mx-auto px-4 sm:px-8 lg:px-12 pt-6 sm:pt-9 pb-7 sm:pb-9 flex flex-col items-center text-center">
          <div className="corner-brackets border border-hairline bg-surface/90 mb-4">
            <div className="corner-brackets-inner px-3 py-1.5 flex items-center gap-2">
              <span className="status-dot-pulse shrink-0" aria-hidden="true" />
              <span className="font-mono text-[10px] tracking-[0.15em] text-silver uppercase">
                {selectedCategory === 'Research'
                  ? 'RESEARCH // ARCHITECTURE & COMPILERS'
                  : 'DISPATCHES // LIVE SYSTEM NOTES'}
              </span>
            </div>
          </div>

          <h1 className="swiss-headline text-[2.15rem] sm:text-[3.1rem] lg:text-[3.75rem] text-white max-w-3xl">
            {selectedCategory === 'Research' ? 'yastr Research' : 'yastr Dispatches'}
          </h1>

          <p className="mt-3 text-sm sm:text-base text-subtext max-w-xl leading-relaxed tracking-[-0.01em]">
            Technical papers, ontology architecture, and notes on compiling company operations into self-improving code.
          </p>

          {/* Sharp Monochrome Category Filter Bar */}
          <div
            className="mt-5 inline-flex flex-wrap items-center justify-center gap-1 p-1 border border-hairline bg-surface/90"
            role="tablist"
            aria-label="Filter dispatches by category"
          >
            {BLOG_CATEGORIES.map((cat) => {
              const isActive = selectedCategory === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => handleSelectCategory(cat)}
                  className={`px-3 sm:px-3.5 py-1.5 font-mono text-[11px] tracking-[0.1em] uppercase transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-white text-black font-semibold'
                      : 'text-subtext hover:text-white'
                  }`}
                >
                  {cat}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* ==================== MAIN CONTENT: FEATURED + DUAL-TRACK BODY ==================== */}
      <main className="w-full max-w-[1440px] mx-auto px-4 sm:px-8 lg:px-12 py-8 sm:py-10 space-y-10 flex-1">
        {/* 50/50 FEATURED DISPATCH CARD WITH INTERACTIVE SCHEMATIC */}
        <article className="corner-brackets border border-hairline bg-surface/90 group">
          <div className="corner-brackets-inner grid grid-cols-1 lg:grid-cols-12">
            <div className="lg:col-span-6 p-6 sm:p-8 flex flex-col justify-between border-b lg:border-b-0 lg:border-r border-hairline">
              <div>
                <div className="flex flex-wrap items-center gap-2.5 font-mono text-[10.5px] tracking-[0.13em] uppercase">
                  <span className="border border-white/40 bg-obsidian px-2 py-0.5 text-white">
                    {featuredPost.code} // FEATURED
                  </span>
                  <span className="border border-hairline px-2 py-0.5 text-subtext">
                    {featuredPost.category}
                  </span>
                  <span className="text-muted">{featuredPost.date}</span>
                </div>

                <h2 className="mt-4 swiss-headline text-[1.75rem] sm:text-[2.2rem] lg:text-[2.45rem] text-white">
                  <a
                    href={`/blog/${featuredPost.slug}`}
                    onClick={(e) => {
                      e.preventDefault();
                      navigateTo(`/blog/${featuredPost.slug}`);
                    }}
                    className="hover:text-silver transition-colors focus:outline-none"
                  >
                    {featuredPost.title}
                  </a>
                </h2>

                <p className="mt-3.5 text-sm sm:text-[15px] text-subtext leading-relaxed max-w-xl">
                  {featuredPost.summary}
                </p>
              </div>

              <div className="mt-6 pt-5 border-t border-hairline/70 flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-2.5 font-mono text-[11px] tracking-[0.08em] text-muted uppercase">
                  <span className="inline-flex h-5 w-5 items-center justify-center bg-white text-black font-sans font-semibold text-[11px] lowercase">
                    y
                  </span>
                  <span className="text-silver">{featuredPost.author}</span>
                  <span>·</span>
                  <span>{featuredPost.readTime} READ</span>
                </div>

                <a
                  href={`/blog/${featuredPost.slug}`}
                  onClick={(e) => {
                    e.preventDefault();
                    navigateTo(`/blog/${featuredPost.slug}`);
                  }}
                  className="bg-white hover:bg-silver text-black font-mono font-semibold text-[11px] tracking-[0.12em] uppercase px-4 py-2 transition-colors inline-flex items-center gap-2"
                >
                  <span>READ DISPATCH</span>
                  <span aria-hidden="true">↗</span>
                </a>
              </div>
            </div>

            <div className="lg:col-span-6 min-h-[240px] sm:min-h-[270px] lg:min-h-[296px]">
              <BlogArtworkBanner pattern={featuredPost.artwork} interactive />
            </div>
          </div>
        </article>

        {/* DUAL-TRACK BODY: 65% CHRONOLOGICAL LEDGER + 35% STICKY SIDEBAR */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-start">
          {/* LEFT: CHRONOLOGICAL DISPATCH LEDGER */}
          <section className="lg:col-span-8" aria-label="All Dispatches">
            <div className="flex items-center justify-between pb-3 border-b border-hairline">
              <h2 className="font-mono text-[11px] font-medium tracking-[0.15em] text-subtext uppercase">
                CHRONOLOGICAL INDEX
              </h2>
              <span className="font-mono text-[11px] tracking-[0.14em] text-muted uppercase">
                {String(listPosts.length).padStart(2, '0')} {listPosts.length === 1 ? 'ENTRY' : 'ENTRIES'}
              </span>
            </div>

            {listPosts.length === 0 ? (
              <div className="py-10 border-b border-hairline flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <p className="text-sm text-subtext">
                  Showing the latest dispatch in <span className="text-white">{selectedCategory}</span> above.
                </p>
                <button
                  type="button"
                  onClick={() => handleSelectCategory('All')}
                  className="self-start sm:self-auto border border-hairline hover:border-white/60 bg-surface px-4 py-2 font-mono text-[11px] tracking-[0.12em] text-white uppercase transition-colors cursor-pointer"
                >
                  VIEW ALL DISPATCHES ↗
                </button>
              </div>
            ) : (
              <div className="divide-y divide-hairline border-b border-hairline">
                {listPosts.map((post) => (
                  <a
                    key={post.slug}
                    href={`/blog/${post.slug}`}
                    onClick={(e) => {
                      e.preventDefault();
                      navigateTo(`/blog/${post.slug}`);
                    }}
                    className="group py-5 flex flex-col sm:grid sm:grid-cols-[96px_84px_1fr_98px_52px_16px] sm:items-center gap-3.5 sm:gap-4 hover:bg-surface/65 transition-colors px-2 -mx-2"
                  >
                    {/* Date & Index */}
                    <div className="flex sm:flex-col items-center sm:items-start justify-between gap-1 font-mono text-[10.5px] tracking-[0.1em] text-muted uppercase">
                      <span>{post.date}</span>
                      <span className="text-white/50">#{post.code}</span>
                    </div>

                    {/* Monochrome Schematic Thumbnail */}
                    <div className="hidden sm:block">
                      <BlogArtworkThumb pattern={post.artwork} />
                    </div>

                    {/* Title + 2-line Summary */}
                    <div className="min-w-0 pr-2">
                      <h3 className="font-sans text-base sm:text-[17px] font-medium tracking-[-0.02em] text-white group-hover:text-silver transition-colors">
                        {post.title}
                      </h3>
                      <p className="mt-1 text-xs sm:text-[13px] text-subtext line-clamp-2 leading-relaxed">
                        {post.summary}
                      </p>
                    </div>

                    {/* Fixed-width Category Tag + Read Time + Arrow */}
                    <div className="flex items-center justify-between sm:contents pt-1 sm:pt-0">
                      <span className="sm:w-[98px] text-center border border-hairline bg-obsidian px-2.5 py-1 font-mono text-[10px] tracking-[0.12em] text-silver uppercase">
                        {post.category}
                      </span>
                      <div className="flex items-center gap-3 sm:contents">
                        <span className="font-mono text-[10.5px] tracking-[0.1em] text-muted uppercase sm:text-right">
                          {post.readTime}
                        </span>
                        <span
                          className="font-mono text-xs text-muted group-hover:text-white group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all sm:text-right"
                          aria-hidden="true"
                        >
                          ↗
                        </span>
                      </div>
                    </div>
                  </a>
                ))}
              </div>
            )}
          </section>

          {/* RIGHT: STICKY SIDEBAR (ARCHITECTURE SPECS + COMPACT WAITLIST) */}
          <aside className="lg:col-span-4 space-y-6 lg:sticky lg:top-8">
            {/* Pinned Architecture Specs (Deep-links into article sections) */}
            <div className="border border-hairline bg-surface/90 p-5">
              <div className="flex items-center justify-between pb-3 border-b border-hairline">
                <span className="font-mono text-[11px] font-medium tracking-[0.15em] text-white uppercase">
                  RESEARCH &amp; SPECS
                </span>
                <span className="font-mono text-[10px] tracking-[0.12em] text-muted uppercase">
                  DEEP LINKS
                </span>
              </div>

              <div className="mt-3 space-y-2">
                {RESEARCH_SPECS.map((spec) => (
                  <a
                    key={spec.code}
                    href={spec.href}
                    onClick={(e) => {
                      e.preventDefault();
                      navigateTo(spec.href);
                    }}
                    className="block border border-hairline/80 border-l-2 border-l-hairline hover:border-hairline hover:border-l-white bg-obsidian p-3 transition-colors group"
                  >
                    <div className="flex items-center justify-between font-mono text-[10px] tracking-[0.12em] text-muted uppercase">
                      <span>
                        {spec.code} // <span className="text-silver">{spec.tag}</span>
                      </span>
                      <span className="group-hover:text-white transition-colors">↗</span>
                    </div>
                    <div className="mt-1.5 text-xs sm:text-[13px] font-medium text-silver group-hover:text-white transition-colors leading-snug">
                      {spec.title}
                    </div>
                  </a>
                ))}
              </div>
            </div>

            {/* Compact Waitlist Conversion Box */}
            <div className="border border-hairline bg-surface/90 p-5">
              <div className="flex items-center gap-2 pb-2">
                <span className="status-dot-pulse shrink-0" aria-hidden="true" />
                <span className="font-mono text-[11px] font-medium tracking-[0.14em] text-white uppercase">
                  PRIVATE BETA ACCESS
                </span>
              </div>
              <p className="text-xs text-subtext leading-relaxed mb-4">
                Compiling UK B2B operations into deterministic code. Join the onboarding queue for early access &amp; engineering dispatches.
              </p>

              <WaitlistBox variant="compact" source="blog_sidebar" />

              <div className="mt-3 border border-dashed border-hairline bg-obsidian/80 px-3 py-2 flex items-center justify-between font-mono text-[10px] tracking-[0.12em] text-muted uppercase">
                <span>
                  STATUS: PRIVATE BETA<span className="cursor-blink" aria-hidden="true" />
                </span>
                <span>SCHEMA v2.4</span>
              </div>
            </div>
          </aside>
        </div>
      </main>

      {/* ==================== MINIMAL MONOCHROME FOOTER ==================== */}
      <footer className="w-full max-w-[1440px] mx-auto px-4 sm:px-8 lg:px-12 py-6 border-t border-hairline/70 flex flex-wrap items-center justify-between gap-3 font-mono text-[10.5px] tracking-[0.12em] text-muted uppercase">
        <span>YASTR // TURNING BUSINESSES INTO CODE</span>
        <div className="flex items-center gap-5">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              navigateTo('/');
            }}
            className="hover:text-white transition-colors"
          >
            HOME
          </a>
          <a
            href="/research"
            onClick={(e) => {
              e.preventDefault();
              navigateTo('/research');
            }}
            className="hover:text-white transition-colors"
          >
            RESEARCH
          </a>
          <a
            href="/blog"
            onClick={(e) => {
              e.preventDefault();
              navigateTo('/blog');
            }}
            className="hover:text-white transition-colors"
          >
            BLOG
          </a>
        </div>
      </footer>
    </div>
  );
}
