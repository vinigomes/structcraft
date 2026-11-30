import { useEffect, useState } from 'react';

import { loadMcpConfig, type McpConfig } from '../lib/data.js';

interface Props {
  onClose: () => void;
}

/** Mostra a configuração do servidor MCP com os caminhos desta máquina, pronta para copiar. */
export function McpDialog({ onClose }: Props) {
  const [config, setConfig] = useState<McpConfig | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [copied, setCopied] = useState<string | undefined>();

  useEffect(() => {
    loadMcpConfig()
      .then(setConfig)
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
      });
  }, []);

  const copy = (label: string, text: string) => {
    navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopied(label);
      })
      .catch(() => {
        setCopied(undefined);
      });
  };

  return (
    <div className="overlay" onClick={onClose} role="presentation">
      <div
        className="palette dialog"
        role="dialog"
        aria-label="Usar no Claude"
        onClick={(e) => {
          e.stopPropagation();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
        }}
      >
        <div className="dialog-head">
          <h2 className="panel-title">Usar o StructCraft no Claude</h2>
          <button type="button" className="btn" onClick={onClose}>
            Fechar
          </button>
        </div>
        {error && <p className="error-text dialog-body">{error}</p>}
        {!config && !error && <p className="muted dialog-body">Montando a configuração…</p>}
        {config && (
          <div className="dialog-body">
            <p>
              Com o servidor MCP, o Claude analisa <b>{config.workspace}</b>, investiga ciclos e simula
              refatorações direto na conversa.
            </p>
            <h3>Claude Desktop</h3>
            <ol>
              <li>Abra Configurações → Desenvolvedor → Editar configuração.</li>
              <li>
                Inclua o bloco <code>structcraft</code> dentro de <code>mcpServers</code>, sem apagar os
                servidores que já existem.
              </li>
              <li>Feche o Claude por completo (inclusive pela bandeja) e abra de novo.</li>
            </ol>
            <pre className="code">{config.desktopConfig}</pre>
            <div className="row">
              <button
                type="button"
                className="btn primary"
                onClick={() => {
                  copy('desktop', config.desktopConfig);
                }}
              >
                {copied === 'desktop' ? 'Copiado' : 'Copiar configuração'}
              </button>
            </div>
            <h3>Claude Code</h3>
            <pre className="code">{config.claudeCode}</pre>
            <div className="row">
              <button
                type="button"
                className="btn"
                onClick={() => {
                  copy('code', config.claudeCode);
                }}
              >
                {copied === 'code' ? 'Copiado' : 'Copiar comando'}
              </button>
            </div>
            <p className="muted">
              O caminho do Node e do StructCraft é o desta máquina. Se mover a instalação, gere de novo.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
