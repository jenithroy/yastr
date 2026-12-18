import { useEffect } from 'react';
import { BlogArtworkBanner } from '../components/BlogArtwork';
import { navigateTo, PublicHeader } from '../components/PublicHeader';
import { WaitlistBox } from '../components/WaitlistBox';
import { BLOG_POSTS, getPostBySlug } from '../data/blogPosts';

interface BlogPostPageProps {
  slug: string;
}

export function BlogPostPage({ slug }: BlogPostPageProps) {
  const post = getPostBySlug(slug);

  useEffect(() => {
    document.title = post ? `${post.title} — yastr` : 'Dispatch Not Found — yastr';
    if (post && window.location.hash) {
      const targetId = window.location.hash.slice(1);
      requestAnimationFrame(() => {
        document.getElementById(targetId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  }, [post]);

  if (!post) {
    return (
      <div className="yastr-landing mono-grid-bg min-h-[100dvh] flex flex-col text-white selection:bg-white selection:text-black">
        <PublicHeader activeSection="blog" />
        <main className="flex-1 flex flex-col items-center justify-center px-4 text-center">
          <div className="corner-brackets border border-hairline bg-surface p-8 max-w-md w-full">
            <div className="corner-brackets-inner space-y-4">
              <div className="font-mono text-xs tracking-[0.15em] text-muted uppercase">
                404 // DISPATCH NOT FOUND
              </div>
              <p className="text-sm text-subtext">
                That dispatch does not exist or has moved.
              </p>
              <a
                href="/blog"
                onClick={(e) => {
                  e.preventDefault();
                  navigateTo('/blog');
                }}
                className="inline-block bg-white hover:bg-silver text-black font-mono font-semibold text-xs tracking-[0.1em] uppercase px-5 py-2.5 transition-colors"
              >
                ← BACK TO DISPATCHES
              </a>
            </div>
          </div>
        </main>
      </div>
    );
  }

  const headings = post.blocks.filter(
    (b): b is { type: 'h2'; id: string; text: string } => b.type === 'h2',
  );
  const currentIdx = BLOG_POSTS.findIndex((p) => p.slug === post.slug);
  const prevPost = currentIdx > 0 ? BLOG_POSTS[currentIdx - 1] : undefined;
  const nextPost =
    currentIdx >= 0 && currentIdx < BLOG_POSTS.length - 1 ? BLOG_POSTS[currentIdx + 1] : undefined;

  return (
    <div className="yastr-landing mono-grid-bg min-h-[100dvh] flex flex-col text-white selection:bg-white selection:text-black">
      <PublicHeader activeSection={post.category === 'Research' ? 'research' : 'blog'} />

      <main className="w-full max-w-[1140px] mx-auto px-4 sm:px-8 py-8 sm:py-12 flex-1">
        {/* Top Breadcrumb & Metadata */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-6 border-b border-hairline">
          <a
            href="/blog"
            onClick={(e) => {
              e.preventDefault();
              navigateTo('/blog');
            }}
            className="font-mono text-[11px] tracking-[0.12em] text-subtext hover:text-white uppercase transition-colors"
          >
            ← ALL DISPATCHES
          </a>

          <div className="flex flex-wrap items-center gap-2.5 font-mono text-[10.5px] tracking-[0.12em] text-muted uppercase">
            <span className="border border-hairline bg-surface px-2 py-0.5 text-white">
              {post.category}
            </span>
            <span>{post.date}</span>
            <span>·</span>
            <span>{post.readTime} READ</span>
          </div>
        </div>

        {/* Article Header */}
        <header className="pt-8 sm:pt-10 pb-8">
          <h1 className="swiss-headline text-[2rem] sm:text-[3rem] lg:text-[3.5rem] text-white max-w-4xl">
            {post.title}
          </h1>
          <p className="mt-4 text-base sm:text-lg text-subtext leading-relaxed max-w-2xl">
            {post.summary}
          </p>
          <div className="mt-5 flex items-center gap-2.5 font-mono text-[11px] tracking-[0.1em] text-muted uppercase">
            <span className="inline-flex h-5 w-5 items-center justify-center bg-white text-black font-sans font-semibold text-[11px] lowercase">
              y
            </span>
            <span className="text-silver">{post.author}</span>
            <span>·</span>
            <span>DISPATCH #{post.code}</span>
          </div>
        </header>

        {/* Interactive Schematic Banner */}
        <div className="corner-brackets border border-hairline bg-surface mb-10 sm:mb-12">
          <div className="corner-brackets-inner h-[240px] sm:h-[290px]">
            <BlogArtworkBanner pattern={post.artwork} interactive />
          </div>
        </div>

        {/* 2-Column Reading Layout: Sticky TOC + Narrow Editorial Column */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
          {headings.length > 0 && (
            <aside className="hidden lg:block lg:col-span-3 lg:sticky lg:top-8">
              <div className="border-l border-hairline pl-4 space-y-2.5">
                <div className="font-mono text-[10px] tracking-[0.15em] text-muted uppercase pb-1">
                  SECTIONS
                </div>
                {headings.map((h) => (
                  <a
                    key={h.id}
                    href={`#${h.id}`}
                    className="block font-mono text-[11px] leading-snug text-subtext hover:text-white transition-colors"
                  >
                    {h.text}
                  </a>
                ))}
              </div>
            </aside>
          )}

          <article className={`${headings.length > 0 ? 'lg:col-span-9' : 'lg:col-span-12'} max-w-[680px] space-y-6`}>
            {post.blocks.map((block, idx) => {
              if (block.type === 'h2') {
                return (
                  <h2
                    key={block.id}
                    id={block.id}
                    className="pt-4 font-mono text-xs sm:text-[13px] font-semibold tracking-[0.12em] uppercase text-white border-t border-hairline/70"
                  >
                    {block.text}
                  </h2>
                );
              }
              if (block.type === 'p') {
                return (
                  <p key={idx} className="text-[15px] sm:text-base text-silver leading-[1.75]">
                    {block.text}
                  </p>
                );
              }
              if (block.type === 'callout') {
                return (
                  <div key={idx} className="corner-brackets border border-white/25 bg-surface p-5 my-6">
                    <div className="corner-brackets-inner space-y-1.5">
                      <div className="font-mono text-[10px] tracking-[0.15em] text-white uppercase">
                        {block.label}
                      </div>
                      <p className="text-sm text-silver leading-relaxed">{block.text}</p>
                    </div>
                  </div>
                );
              }
              if (block.type === 'code') {
                return (
                  <div key={idx} className="border border-hairline bg-[#080808] overflow-hidden my-6">
                    <div className="px-4 py-2 border-b border-hairline bg-surface font-mono text-[10.5px] tracking-[0.1em] text-muted flex items-center justify-between">
                      <span>{block.filename}</span>
                      <span>SPEC</span>
                    </div>
                    <pre className="p-4 overflow-x-auto font-mono text-xs leading-relaxed text-silver">
                      <code>{block.code}</code>
                    </pre>
                  </div>
                );
              }
              return (
                <ul key={idx} className="space-y-2.5 pl-4 border-l border-hairline">
                  {block.items.map((item, itemIdx) => (
                    <li key={itemIdx} className="text-[15px] text-silver leading-relaxed">
                      <span className="font-mono text-white/60 mr-2">—</span>
                      {item}
                    </li>
                  ))}
                </ul>
              );
            })}

            {/* End-of-Article Waitlist CTA */}
            <div className="mt-12 pt-8 border-t border-hairline">
              <div className="border border-hairline bg-surface/90 p-6 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] tracking-[0.14em] text-white uppercase">
                    REQUEST EARLY ACCESS
                  </span>
                  <span className="font-mono text-[10px] tracking-[0.12em] text-muted uppercase">
                    SCHEMA v2.4
                  </span>
                </div>
                <p className="text-sm text-subtext leading-relaxed">
                  Join the private beta queue for yastr’s governed business ontology and £-recovery inbox.
                </p>
                <WaitlistBox variant="hero" source={`article_${post.code}`} />
              </div>
            </div>

            {/* Prev / Next Navigation */}
            <nav
              className="pt-8 border-t border-hairline grid grid-cols-1 sm:grid-cols-2 gap-4"
              aria-label="Dispatch navigation"
            >
              {prevPost ? (
                <a
                  href={`/blog/${prevPost.slug}`}
                  onClick={(e) => {
                    e.preventDefault();
                    navigateTo(`/blog/${prevPost.slug}`);
                  }}
                  className="border border-hairline hover:border-white/50 bg-surface/70 p-4 transition-colors group"
                >
                  <div className="font-mono text-[10px] tracking-[0.12em] text-muted uppercase">
                    ← PREVIOUS
                  </div>
                  <div className="mt-1 text-sm font-medium text-silver group-hover:text-white transition-colors">
                    {prevPost.title}
                  </div>
                </a>
              ) : (
                <div />
              )}

              {nextPost && (
                <a
                  href={`/blog/${nextPost.slug}`}
                  onClick={(e) => {
                    e.preventDefault();
                    navigateTo(`/blog/${nextPost.slug}`);
                  }}
                  className="border border-hairline hover:border-white/50 bg-surface/70 p-4 transition-colors text-left sm:text-right group"
                >
                  <div className="font-mono text-[10px] tracking-[0.12em] text-muted uppercase">
                    NEXT →
                  </div>
                  <div className="mt-1 text-sm font-medium text-silver group-hover:text-white transition-colors">
                    {nextPost.title}
                  </div>
                </a>
              )}
            </nav>
          </article>
        </div>
      </main>
    </div>
  );
}
