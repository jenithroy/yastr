export function navigateTo(path: string) {
  const [pathnamePart, hashPart] = path.split('#');
  const targetPathname = pathnamePart || '/';
  const currentFull = `${window.location.pathname}${window.location.hash}`;
  if (currentFull === path) return;

  if (window.location.pathname !== targetPathname || window.location.hash !== (hashPart ? `#${hashPart}` : '')) {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }

  if (hashPart) {
    requestAnimationFrame(() => {
      const el = document.getElementById(hashPart);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  } else {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }
}

interface PublicHeaderProps {
  activeSection: 'home' | 'research' | 'blog';
}

export function PublicHeader({ activeSection }: PublicHeaderProps) {
  return (
    <header className="w-full max-w-[1440px] mx-auto px-4 sm:px-8 lg:px-12 pt-4 sm:pt-7 pb-2 flex items-center justify-between gap-2 z-20 shrink-0">
      {/* Left: Monochrome Swiss Wordmark + Nav Links */}
      <div className="flex items-center gap-4 sm:gap-10 min-w-0">
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            navigateTo('/');
          }}
          className="flex items-center focus:outline-none shrink-0"
          aria-label="yastr home"
        >
          <span className="font-sans font-medium text-[20px] sm:text-[21px] tracking-[-0.045em] text-white lowercase leading-none hover:opacity-80 transition-opacity">
            yastr
          </span>
        </a>

        <nav className="flex items-center gap-3.5 sm:gap-7" aria-label="Primary">
          <a
            href="/research"
            onClick={(e) => {
              e.preventDefault();
              navigateTo('/research');
            }}
            className={`text-xs sm:text-sm font-normal tracking-[-0.015em] transition-colors py-1.5 px-1 cursor-pointer ${
              activeSection === 'research'
                ? 'text-white underline underline-offset-8 decoration-white/80'
                : 'text-subtext hover:text-white'
            }`}
          >
            Research
          </a>
          <a
            href="/blog"
            onClick={(e) => {
              e.preventDefault();
              navigateTo('/blog');
            }}
            className={`text-xs sm:text-sm font-normal tracking-[-0.015em] transition-colors py-1.5 px-1 cursor-pointer ${
              activeSection === 'blog'
                ? 'text-white underline underline-offset-8 decoration-white/80'
                : 'text-subtext hover:text-white'
            }`}
          >
            Blog
          </a>
        </nav>
      </div>

      {/* Right: Minimalist Monochrome Status Badge with 1px Corner Brackets */}
      <div className="corner-brackets border border-hairline bg-surface/90 shrink-0">
        <div className="corner-brackets-inner px-2.5 sm:px-3.5 py-1.5 sm:py-2 flex items-center gap-2 sm:gap-2.5">
          <span className="status-dot-pulse shrink-0" aria-hidden="true" />
          <span className="font-mono text-[9.5px] sm:text-[11px] font-medium tracking-[0.14em] text-white uppercase whitespace-nowrap">
            COMING SOON
          </span>
        </div>
      </div>
    </header>
  );
}
