import { useEffect, useState } from 'react';

/**
 * Muda sempre que o tema muda: preferência do sistema, data-theme no <html> ou as variáveis
 * --vscode-* que o VS Code reescreve no <html> ao trocar de tema. Quem desenha em canvas
 * (a matriz) usa isso para redesenhar; o resto da interface segue o CSS sozinho.
 */
export function useThemeVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const bump = () => {
      setVersion((v) => v + 1);
    };
    const observer = new MutationObserver(bump);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'style', 'class'],
    });
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', bump);
    return () => {
      observer.disconnect();
      media.removeEventListener('change', bump);
    };
  }, []);
  return version;
}
