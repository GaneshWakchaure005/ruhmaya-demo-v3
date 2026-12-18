import { createContext, useContext } from 'react';
import type { AnchorHTMLAttributes } from 'react';

type Navigation = {
  pathname: string;
  search: URLSearchParams;
  navigate: (href: string, replace?: boolean) => void;
  available: (href: string) => boolean;
  staffDestination: (href: string, role: 'owner' | 'instructor') => boolean;
};

export const NavigationContext = createContext<Navigation | null>(null);

export function useNavigation() {
  const navigation = useContext(NavigationContext);
  if (!navigation) throw new Error('Navigation requires the RUHMAYA shell.');
  return navigation;
}

export function Link({ href, onClick, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  const navigation = useNavigation();
  return <a href={href} {...props} onClick={event => {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ||
        props.target || props.download || !navigation.available(href)) return;
    event.preventDefault();
    navigation.navigate(href);
  }}/>;
}

export function localURL(value: string) {
  if (!value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(value)) return;
  const url = new URL(value, window.location.origin);
  if (url.origin === window.location.origin) return url;
}
