import { useEffect, useState } from 'react';
import { BlogArtworkBanner, BlogArtworkThumb } from '../components/BlogArtwork';
import { BlogHeroGraph } from '../components/BlogHeroGraph';
import { navigateTo, PublicHeader } from '../components/PublicHeader';
import { WaitlistBox } from '../components/WaitlistBox';
import { BLOG_CATEGORIES, BLOG_POSTS, type BlogCategory } from '../data/blogPosts';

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
        ? 'yastr — Research'
        : 'yastr — Dispatches';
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

      {/* ==================== CALM EDITORIAL HERO WITH WING WIREFRAME GRAPH ==================== */}
      <section className="relative border-b border-hairline/70 overflow-hidden">
        <BlogHeroGraph />

        <div className="relative z-10 w-full max-w-[1040px] mx-auto px-4 sm:px-8 pt-10 sm:pt-12 pb-8 sm:pb-10 flex flex-col items-center text-center">
          <h1 className="swiss-headline text-[2.25rem] sm:text-[3.25rem] lg:text-[3.75rem] text-white">
            {selectedCategory === 'Research' ? 'yastr Research' : 'yastr Dispatches'}
          </h1>

          <p className="mt-3 text-sm sm:text-base text-subtext max-w-lg leading-relaxed tracking-[-0.01em]">
            Notes on compiling company operations into deterministic code and self-improving loops.
          </p>

          {/* Clean Category Filter Tabs */}
          <div
            className="mt-6 inline-flex flex-wrap items-center justify-center gap-1 p-1 border border-hairline bg-surface/90"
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
                  className={`px-3 sm:px-3.5 py-1.5 font-mono text-[11px] tracking-[0.08em] uppercase transition-colors cursor-pointer ${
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

      {/* ==================== MAIN SINGLE-COLUMN EDITORIAL FLOW ==================== */}
      <main className="w-full max-w-[1040px] mx-auto px-4 sm:px-8 py-9 sm:py-12 space-y-12 flex-1">
        {/* 50/50 FEATURED DISPATCH CARD */}
        <article
          onClick={() => navigateTo(`/blog/${featuredPost.slug}`)}
          className="corner-brackets border border-hairline hover:border-white/40 bg-surface/90 transition-colors cursor-pointer group"
        >
          <div className="corner-brackets-inner grid grid-cols-1 lg:grid-cols-12">
            <div className="lg:col-span-6 p-6 sm:p-8 flex flex-col justify-between border-b lg:border-b-0 lg:border-r border-hairline">
              <div>
                <span className="inline-block border border-hairline px-2.5 py-0.5 font-mono text-[10px] tracking-[0.12em] text-silver uppercase">
                  {featuredPost.category}
                </span>

                <h2 className="mt-4 swiss-headline text-[1.7rem] sm:text-[2.15rem] lg:text-[2.3rem] text-white group-hover:text-silver transition-colors">
                  {featuredPost.title}
                </h2>

                <p className="mt-3.5 text-sm sm:text-[15px] text-subtext leading-relaxed">
                  {featuredPost.summary}
                </p>
              </div>

              <div className="mt-7 pt-4 border-t border-hairline/70 flex items-center justify-between gap-3 font-mono text-[11px] tracking-[0.06em] text-muted uppercase">
                <div className="flex items-center gap-2.5">
                  <span className="inline-flex h-5 w-5 items-center justify-center bg-white text-black font-sans font-semibold text-[11px] lowercase">
                    y
                  </span>
                  <span className="text-silver">{featuredPost.author}</span>
                  <span>·</span>
                  <span>{featuredPost.date}</span>
                  <span>·</span>
                  <span>{featuredPost.readTime}</span>
                </div>
                <span
                  className="text-subtext group-hover:text-white group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all"
                  aria-hidden="true"
                >
                  ↗
                </span>
              </div>
            </div>

            <div className="lg:col-span-6 min-h-[220px] sm:min-h-[260px] lg:min-h-[280px]">
              <BlogArtworkBanner pattern={featuredPost.artwork} interactive />
            </div>
          </div>
        </article>

        {/* CLEAN CHRONOLOGICAL LEDGER */}
        {listPosts.length > 0 ? (
          <section aria-label="More Dispatches">
            <div className="divide-y divide-hairline border-t border-b border-hairline">
              {listPosts.map((post) => (
                <a
                  key={post.slug}
                  href={`/blog/${post.slug}`}
                  onClick={(e) => {
                    e.preventDefault();
                    navigateTo(`/blog/${post.slug}`);
                  }}
                  className="group py-6 flex flex-col sm:grid sm:grid-cols-[100px_84px_1fr_98px_54px] sm:items-center gap-3.5 sm:gap-5 hover:bg-surface/65 transition-colors px-2 -mx-2"
                >
                  <span className="font-mono text-[11px] tracking-[0.08em] text-muted uppercase">
                    {post.date}
                  </span>

                  <div className="hidden sm:block">
                    <BlogArtworkThumb pattern={post.artwork} />
                  </div>

                  <div className="min-w-0">
                    <h3 className="font-sans text-base sm:text-[17px] font-medium tracking-[-0.02em] text-white group-hover:text-silver transition-colors">
                      {post.title}
                    </h3>
                    <p className="mt-1 text-xs sm:text-[13px] text-subtext line-clamp-2 leading-relaxed">
                      {post.summary}
                    </p>
                  </div>

                  <div className="flex items-center justify-between sm:contents pt-1 sm:pt-0">
                    <span className="sm:w-[98px] text-center border border-hairline bg-obsidian px-2.5 py-1 font-mono text-[10px] tracking-[0.12em] text-silver uppercase">
                      {post.category}
                    </span>
                    <span className="font-mono text-[11px] tracking-[0.08em] text-muted uppercase sm:text-right">
                      {post.readTime}
                    </span>
                  </div>
                </a>
              ))}
            </div>
          </section>
        ) : (
          <div className="py-6 border-t border-b border-hairline flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <p className="text-sm text-subtext">
              Showing the latest dispatch in <span className="text-white">{selectedCategory}</span>.
            </p>
            <button
              type="button"
              onClick={() => handleSelectCategory('All')}
              className="self-start sm:self-auto border border-hairline hover:border-white/60 bg-surface px-4 py-2 font-mono text-[11px] tracking-[0.1em] text-white uppercase transition-colors cursor-pointer"
            >
              View all dispatches ↗
            </button>
          </div>
        )}

        {/* SINGLE QUIET WAITLIST BAR AT BOTTOM */}
        <section className="pt-2">
          <div className="border border-hairline bg-surface/80 p-6 sm:p-8 flex flex-col md:flex-row md:items-center justify-between gap-6">
            <div className="max-w-sm">
              <div className="font-mono text-[11px] tracking-[0.14em] text-white uppercase">
                EARLY ACCESS
              </div>
              <p className="mt-1.5 text-xs sm:text-sm text-subtext leading-relaxed">
                Get notified when new dispatches and private beta slots open.
              </p>
            </div>
            <div className="w-full md:max-w-[440px]">
              <WaitlistBox variant="hero" source="blog_footer" />
            </div>
          </div>
        </section>
      </main>

      {/* ==================== MINIMAL FOOTER ==================== */}
      <footer className="w-full max-w-[1040px] mx-auto px-4 sm:px-8 py-6 border-t border-hairline/70 flex flex-wrap items-center justify-between gap-3 font-mono text-[10.5px] tracking-[0.12em] text-muted uppercase">
        <span>yastr</span>
        <div className="flex items-center gap-6">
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
