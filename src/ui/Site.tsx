import { createContext, useContext, useLayoutEffect, type ReactNode } from 'react';
import { House, Wallet } from 'lucide-react';
import './site.css';

export type Site = {
  name: string;
  theme: 'sage' | 'cream' | 'ocean';
  home?: string;
  wallet?: string;
  logo?: string;
  hosted: boolean;
};

const standalone: Site = { name: 'PaperAlong', theme: 'sage', hosted: false };
const SiteContext = createContext(standalone);
export const useSite = () => useContext(SiteContext);

export function SiteProvider({ site = standalone, children }: { site?: Site; children: ReactNode }) {
  // Project and login dialogs are portals to body. Apply the theme there too.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const title = document.title;
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    const previousIcon = icon?.cloneNode(true);
    if (site.name !== standalone.name) document.title = site.name + ' · 论文工作台';
    if (site.theme !== standalone.theme) root.dataset.siteTheme = site.theme;
    if (icon && site.logo === '/api/logo') {
      icon.removeAttribute('type');
      icon.href = site.logo;
    }
    return () => {
      document.title = title;
      delete root.dataset.siteTheme;
      if (icon && previousIcon && site.logo === '/api/logo') icon.replaceWith(previousIcon);
    };
  }, [site.name, site.theme, site.logo]);
  return <SiteContext.Provider value={site}>{children}</SiteContext.Provider>;
}

export function SiteMark({ width }: { width: number }) {
  const { name, logo } = useSite();
  return (
    <>
      <img
        src={logo === '/api/logo' ? logo : '/mark.svg'}
        width={width}
        alt=""
        onError={(event) => {
          if (event.currentTarget.getAttribute('src') === '/api/logo')
            event.currentTarget.src = '/mark.svg';
        }}
      />
      <span title={name}>{name}</span>
    </>
  );
}

export function SiteLinks() {
  const { home, wallet } = useSite();
  if (!home && !wallet) return null;
  return (
    <nav className="site-links" aria-label="平台服务">
      {home && (
        <a href={home} target="_blank" rel="noopener noreferrer" aria-label="平台首页" title="平台首页">
          <House />
          <span>平台首页</span>
        </a>
      )}
      {wallet && (
        <a
          href={wallet}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="我的钱包"
          title="我的钱包"
        >
          <Wallet />
          <span>我的钱包</span>
        </a>
      )}
    </nav>
  );
}
