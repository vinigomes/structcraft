/**
 * Páginas HTML do modo online: a página inicial (servida pelo `structcraft serve` e publicada
 * no GitHub Pages) e a tela de "analisando". Uma fonte só, para as duas não divergirem.
 */

import { faviconLinks } from './icons.js';

export interface LandingOptions {
  /** URL do serviço online (`structcraft serve`). Vazio = sem análise online (só instruções). */
  serviceUrl: string;
  version: string;
  repoUrl: string;
  /** Link para um relatório de demonstração, se houver. */
  demoUrl?: string;
  /** Página da conta (só com login ligado). */
  accountUrl?: string;
  /**
   * Sites com login ligado, na ordem de exibição (ex.: `['GitHub', 'GitLab']`). Com pelo menos
   * um e `accountUrl`, a página diz que o online também analisa repositórios privados.
   */
  loginSites?: readonly string[];
  /** Onde ficam favicon.ico, favicon.svg e apple-touch-icon.png. Padrão `/`; `''` = relativo. */
  assetBase?: string;  /** Link da política de privacidade. Padrão `/privacy`; no site estático, `privacy.html`. */
  privacyUrl?: string;
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const EXAMPLES = ['expressjs/express', 'tj/commander.js', 'sindresorhus/got'];

/** "GitHub", "GitHub ou GitLab", "GitHub, GitLab ou Bitbucket". */
function either(names: readonly string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} ou ${names[names.length - 1] ?? ''}`;
}

/** "GitHub", "GitHub e GitLab", "GitHub, GitLab e Bitbucket". */
function both(names: readonly string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} e ${names[names.length - 1] ?? ''}`;
}

/** "<b>Entrar com GitHub</b> ou <b>Entrar com GitLab</b>". */
function enterButtons(sites: readonly string[]): string {
  const b = sites.map((name) => `<b>Entrar com ${esc(name)}</b>`);
  if (b.length <= 1) return b.join('');
  return `${b.slice(0, -1).join(', ')} ou ${b[b.length - 1] ?? ''}`;
}

/** Seção "Repositórios privados online": passo a passo do login e o que fica guardado. */
function privateBand(accountUrl: string, sites: readonly string[]): string {
  const gitlabNote = sites.includes('GitLab')
    ? ' No GitLab esse passo não existe: aparecem os projetos que a sua conta já enxerga.'
    : '';
  const githubStep = sites.includes('GitHub')
    ? `<li>Só no GitHub: clique em <b>Escolher os repositórios no GitHub</b>, marque os repositórios privados que o StructCraft pode ler e confirme. Dá para mudar essa lista quando quiser.${gitlabNote}</li>`
    : '';
  return `<section class="band" id="privados">
<div class="wrap">
  <h2>Como analisar um repositório privado online</h2>
  <p class="lede" style="margin-bottom:0">Entre com a sua conta do ${esc(either(sites))} e analise os seus repositórios privados sem instalar nada.</p>
  <div class="cols">
    <div>
      <h3>Passo a passo</h3>
      <ol>
        <li>No menu do topo, clique em <a href="${esc(accountUrl)}"><b>Minha conta</b></a>.</li>
        <li>Clique em ${enterButtons(sites)}, conforme onde está o código.</li>
        <li>Na página do ${esc(either(sites))}, autorize o StructCraft. Ele pede só leitura do seu perfil e dos seus repositórios.</li>
        ${githubStep}
        <li>De volta em <b>Minha conta</b>, clique no repositório para abrir a análise.</li>
      </ol>
      ${sites.length > 1 ? `<p>Tem código em mais de um lugar? Depois de entrar com um, ainda em Minha conta, clique em ${either(sites.map((n) => `<b>Conectar o ${esc(n)}</b>`))} para ver tudo numa lista só.</p>` : ''}
    </div>
    <div>
      <h3>O que acontece com o código</h3>
      <ul>
        <li>O código é baixado só para a análise e não fica guardado.</li>
        <li>O resultado (grafo e métricas, sem código) fica na sua conta, separado do de outras pessoas.</li>
        <li>Para sair, use <b>Sair</b> em Minha conta.</li>
        <li>Prefere que o código nem saia da sua máquina? <a href="#local">Rode localmente</a>.</li>
      </ul>
      <p><a class="btn" href="${esc(accountUrl)}">Ir para Minha conta</a></p>
    </div>
  </div>
</div>
</section>
`;
}

/** Matriz de dependências estilizada para o topo: o próprio objeto que a ferramenta desenha. */
function heroMatrix(): string {
  const n = 9;
  const cell = 26;
  // linha depende da coluna; abaixo da diagonal = para cima (ciclo)
  const deps: [number, number, number][] = [
    [0, 2, 4],
    [0, 3, 2],
    [0, 5, 1],
    [1, 3, 6],
    [1, 4, 3],
    [2, 4, 5],
    [2, 6, 2],
    [3, 5, 8],
    [3, 6, 1],
    [4, 6, 3],
    [4, 7, 2],
    [5, 7, 4],
    [5, 8, 2],
    [6, 8, 5],
    [7, 8, 3],
    [6, 3, 2],
    [8, 6, 1],
    [5, 3, 1],
  ];
  const strata = ['#2f6a7d', '#3f8189', '#5f9787', '#86a379', '#a9a868', '#c9a45c'];
  const level = [5, 5, 4, 3, 3, 2, 2, 1, 0];
  const cells = deps
    .map(([r, c, w]) => {
      const up = c < r;
      const fill = up ? '#b3302a' : `rgba(48,64,143,${0.18 + w * 0.06})`;
      return `<rect x="${40 + c * cell + 1}" y="${r * cell + 1}" width="${cell - 2}" height="${cell - 2}" fill="${fill}" rx="1"/><text x="${40 + c * cell + cell / 2}" y="${r * cell + cell / 2 + 4}" text-anchor="middle" font-size="11" fill="${up || w > 4 ? '#fff' : '#1f2b30'}">${w}</text>`;
    })
    .join('');
  const diag = Array.from(
    { length: n },
    (_, i) =>
      `<rect x="${40 + i * cell + 7}" y="${i * cell + 7}" width="${cell - 14}" height="${cell - 14}" fill="#1f2b30"/>`,
  ).join('');
  const gutter = Array.from(
    { length: n },
    (_, i) =>
      `<rect x="24" y="${i * cell + 1}" width="8" height="${cell - 2}" fill="${strata[level[i] ?? 0] ?? '#c9a45c'}" rx="1"/>`,
  ).join('');
  const grid = Array.from(
    { length: n + 1 },
    (_, i) =>
      `<line x1="40" y1="${i * cell}" x2="${40 + n * cell}" y2="${i * cell}"/><line x1="${40 + i * cell}" y1="0" x2="${40 + i * cell}" y2="${n * cell}"/>`,
  ).join('');
  const box = `<rect x="${40 + 3 * cell}" y="${3 * cell}" width="${4 * cell}" height="${4 * cell}" fill="none" stroke="#5d6b70" stroke-width="1.5"/>`;
  return `<svg class="hero-matrix" viewBox="0 0 ${40 + n * cell + 4} ${n * cell + 4}" role="img" aria-label="Exemplo de matriz de dependências com um ciclo destacado em vermelho"><g stroke="#e1e5df" stroke-width="1">${grid}</g>${gutter}${cells}${diag}${box}</svg>`;
}

export function renderLanding(o: LandingOptions): string {
  const service = o.serviceUrl.replace(/\/$/, '');
  const online = service !== '';
  const mcpUrl = online ? `${service}/mcp` : 'https://<seu-serviço>/mcp';
  const releases = `${o.repoUrl}/releases/latest`;
  const sites = online && o.accountUrl ? (o.loginSites ?? []) : [];
  const login = sites.length > 0 && o.accountUrl !== undefined;

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>StructCraft — arquitetura do seu código, sem achismo</title>
<meta name="description" content="Matriz de dependências, ciclos, camadas e simulação de refatoração para bases TypeScript e JavaScript. ${login ? `Online para repositórios públicos e privados (${esc(both(sites))}) ou local` : 'Online para repositórios públicos, local para privados'}, com servidor MCP para sua IA." />
${faviconLinks(o.assetBase)}
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=Barlow+Semi+Condensed:wght@400;500;600&display=swap" rel="stylesheet" />
<style>
/*
  VOICE: ferramenta de engenharia, direta e precisa.
  IDEA: corte geológico do código — estratos (níveis) e a falha vermelha (ciclo).
  PICTURE: a própria matriz de dependências, com a célula que volta em cinábrio.
  COLOUR and TYPE: papel-ardósia, tinta mineral, índigo de ação, cinábrio só para erro; Barlow Semi Condensed.
  LAYOUT: matriz e formulário no primeiro olhar; depois local (privados), Claude/MCP e o que ele mostra.
*/
:root{color-scheme:light dark;--bg:light-dark(#eceFea,#161c1f);--raised:light-dark(#f6f7f4,#1f272b);--sunk:light-dark(#e1e5df,#273136);--rule:light-dark(#c9d0c9,#3a464b);--ink:light-dark(#1f2b30,#e8ece8);--graphite:light-dark(#5d6b70,#a7b3b5);--select:light-dark(#30408f,#8c9cf0);--cinnabar:light-dark(#b3302a,#ef7a72)}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:17px/1.55 'Barlow Semi Condensed','Arial Narrow',system-ui,sans-serif;overflow-x:clip;font-variant-numeric:tabular-nums}
a{color:var(--select)}
.wrap{max-width:1180px;margin:0 auto;padding:0 max(4vw,16px)}
header.top{display:flex;align-items:center;gap:1.2rem;padding:14px 0;flex-wrap:wrap}
header.top strong{font-size:20px;letter-spacing:-.01em}
header.top nav{display:flex;gap:1.1rem;flex-wrap:wrap;margin-left:auto}
header.top nav a{color:var(--ink);text-decoration:none}
header.top nav a:hover{text-decoration:underline}
.hero{display:grid;grid-template-columns:minmax(0,1.05fr) minmax(0,.95fr);gap:clamp(24px,4vw,56px);align-items:center;padding:clamp(24px,5vw,64px) 0 clamp(28px,5vw,56px)}
h1{font-size:clamp(34px,4.6vw,52px);line-height:1.05;margin:0 0 14px;font-weight:600;text-wrap:balance}
.lede{font-size:19px;color:var(--graphite);margin:0 0 22px;max-width:36em}
form.analyze{display:flex;gap:8px;flex-wrap:wrap;max-width:36rem}
form.analyze input{flex:1 1 16rem;font:inherit;font-size:17px;padding:11px 12px;border:1px solid var(--rule);border-radius:4px;background:var(--raised);color:var(--ink);min-height:46px}
button,.btn{font:inherit;font-size:17px;padding:11px 18px;border-radius:4px;border:1px solid var(--select);background:var(--select);color:#fff;cursor:pointer;min-height:46px;text-decoration:none;display:inline-flex;align-items:center}
.btn.ghost{background:transparent;color:var(--select)}
:focus-visible{outline:2px solid var(--select);outline-offset:2px}
.examples{margin:12px 0 0;color:var(--graphite);font-size:15px}
.examples button{background:none;border:0;color:var(--select);padding:0 4px;min-height:0;font-size:15px;text-decoration:underline;cursor:pointer}
.note{font-size:15px;color:var(--graphite);margin-top:14px}
.fig{background:var(--raised);border:1px solid var(--rule);border-radius:6px;padding:18px}
.hero-matrix{width:100%;height:auto;display:block;font-family:inherit}
.legend{display:flex;gap:16px;flex-wrap:wrap;font-size:14px;color:var(--graphite);margin-top:10px}
.sw{display:inline-block;width:11px;height:11px;border-radius:1px;margin-right:6px;vertical-align:-1px}
.band{padding:clamp(28px,4vw,56px) 0;border-top:1px solid var(--rule)}
.band.raised{background:var(--raised)}
h2{font-size:clamp(26px,3vw,34px);line-height:1.1;margin:0 0 10px;font-weight:600;text-wrap:balance}
.cols{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:clamp(20px,3vw,44px);margin-top:20px}
h3{font-size:20px;margin:0 0 8px;font-weight:600}
pre{background:var(--sunk);border:1px solid var(--rule);border-radius:4px;padding:12px 14px;overflow-x:auto;font:14px/1.5 ui-monospace,'Cascadia Code',Consolas,monospace;margin:8px 0 6px;white-space:pre}
code{font-family:ui-monospace,'Cascadia Code',Consolas,monospace;font-size:.88em;overflow-wrap:anywhere}
.copy{font-size:14px;padding:4px 10px;min-height:32px}
ol,ul{padding-left:1.2rem;margin:.4rem 0}
li{margin:.25rem 0}
.what{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:clamp(16px,2.5vw,32px);margin-top:18px}
.what p{margin:.2rem 0 0;color:var(--graphite)}
footer{padding:28px 0 40px;color:var(--graphite);font-size:15px;border-top:1px solid var(--rule)}
.err{color:var(--cinnabar);font-size:15px;margin-top:8px;min-height:1.2em}
@media(max-width:860px){.hero{grid-template-columns:minmax(0,1fr)}.cols,.what{grid-template-columns:minmax(0,1fr)}}
@media(prefers-reduced-motion:reduce){*{transition:none!important}}
</style>
</head>
<body>
<div class="wrap">
<header class="top">
  <strong>StructCraft</strong>
  <span style="color:var(--graphite);font-size:15px">v${esc(o.version)}</span>
  <nav aria-label="Seções">
    ${login ? '<a href="#privados">Repositórios privados</a>' : ''}
    <a href="#local">Rodar localmente</a>
    <a href="#mcp">Conectar à sua IA</a>
    ${o.demoUrl ? `<a href="${esc(o.demoUrl)}">Demonstração</a>` : ''}
    ${o.accountUrl ? `<a href="${esc(o.accountUrl)}">Minha conta</a>` : ''}
    <a href="${esc(o.repoUrl)}">GitHub</a>
  </nav>
</header>

<section class="hero">
  <div>
    <h1>Veja a arquitetura do seu código como ela é, não como o diagrama diz</h1>
    <p class="lede">Matriz de dependências, ciclos em qualquer nível, regras de camadas e simulação de refatoração para bases TypeScript e JavaScript. Com servidor MCP para a sua IA investigar e planejar melhorias.</p>
    ${
      online
        ? `<form class="analyze" id="analyze" action="${esc(service)}/go" method="get">
      <label for="repo" class="sr-only" style="position:absolute;left:-9999px">Repositório público do GitHub</label>
      <input id="repo" name="repo" placeholder="dono/repo ou URL do GitHub" autocomplete="off" required />
      <button type="submit">Analisar</button>
    </form>
    <p class="examples">Experimente: ${EXAMPLES.map((e) => `<button type="button" data-repo="${e}">${e}</button>`).join(' ')}</p>
    <p class="err" id="err" role="alert"></p>
    ${
      login
        ? `<p class="note">Aqui vão repositórios públicos do GitHub. Para repositórios privados do ${esc(either(sites))}, entre em <a href="${esc(o.accountUrl ?? '')}">Minha conta</a> (<a href="#privados">veja o passo a passo</a>). A primeira análise de um repositório pode levar até um minuto.</p>`
        : '<p class="note">Online só para repositórios públicos. A primeira análise pode levar até um minuto (o servidor gratuito acorda e clona o repo).</p>'
    }`
        : `<p><a class="btn" href="#local">Começar</a></p>`
    }
  </div>
  <div class="fig">
    ${heroMatrix()}
    <div class="legend"><span><span class="sw" style="background:rgba(48,64,143,.45)"></span>linha depende da coluna</span><span><span class="sw" style="background:#b3302a"></span>dependência para cima: ciclo</span><span><span class="sw" style="background:#c9a45c"></span><span class="sw" style="background:#2f6a7d"></span>nível</span></div>
  </div>
</section>
</div>

${login ? privateBand(o.accountUrl ?? '', sites) : ''}<section class="band raised" id="local">
<div class="wrap">
  ${
    login
      ? `<h2>Prefere não enviar o código? Rode na sua máquina</h2>
  <p class="lede" style="margin-bottom:0">Localmente, o código nunca sai do seu computador. É o caminho para bases da empresa que não podem ir para serviços externos. Requer Node.js 22 ou mais novo.</p>`
      : `<h2>Repositório privado? Rode na sua máquina</h2>
  <p class="lede" style="margin-bottom:0">Localmente, o código nunca sai do seu computador. É o caminho para bases da empresa e repositórios privados. Requer Node.js 22 ou mais novo.</p>`
  }
  <div class="cols">
    <div>
      <h3>Pelo terminal</h3>
      <pre>cd caminho/do/seu/repo
npx structcraft ui .</pre>
      <p>Abre a interface no navegador. Para vários repos juntos, crie um <code>structcraft.yml</code> listando-os em <code>repos:</code> e rode na pasta que contém o arquivo.</p>
      <pre>npx structcraft cycles .        # ciclos e onde cortar
npx structcraft rules-check .   # violações de camadas
npx structcraft report . --out arquitetura.html</pre>
    </div>
    <div>
      <h3>App desktop</h3>
      <p>Instaladores para Windows, macOS e Linux na <a href="${esc(releases)}">página de releases</a>. Ao abrir, escolha a pasta do projeto.</p>
      <h3 style="margin-top:18px">No CI, sem deixar piorar</h3>
      <pre>npx structcraft baseline-save .
npx structcraft check . --format github</pre>
      <p>O <code>check</code> só falha quando surge um ciclo ou uma violação nova em relação ao baseline. Também gera relatório para GitLab e JUnit.</p>
    </div>
  </div>
</div>
</section>

<section class="band" id="mcp">
<div class="wrap">
  <h2>Conecte à sua IA pelo MCP</h2>
  <p class="lede" style="margin-bottom:0">Com o servidor MCP, o Claude (ou outra IA compatível) roda as análises, investiga dependências e simula refatorações antes de propor mudanças.</p>
  <div class="cols">
    <div>
      <h3>${login ? 'No seu computador: MCP local' : 'Repositórios privados: MCP local'}</h3>
      <p>Gere a configuração com os caminhos da sua máquina:</p>
      <pre>npx structcraft mcp-config caminho/do/repo</pre>
      <ol>
        <li>No Claude Desktop: Configurações → Desenvolvedor → Editar configuração.</li>
        <li>Cole o bloco <code>structcraft</code> dentro de <code>mcpServers</code>.</li>
        <li>Feche o Claude por completo e abra de novo.</li>
      </ol>
      <p>O mesmo comando mostra a linha pronta para o Claude Code. No app desktop, use o botão <b>Usar no Claude</b>.</p>
    </div>
    <div>
      <h3>${login ? 'Sem instalar: MCP online' : 'Repositórios públicos: MCP online'}</h3>
      ${
        online
          ? `<p>Adicione como conector personalizado no Claude (Personalizar → Conectores → Adicionar conector personalizado):</p>
      <pre id="mcp-url">${esc(mcpUrl)}</pre>
      <button type="button" class="btn ghost copy" data-copy="mcp-url">Copiar URL</button>
      ${login ? `<p>Ao conectar, a sua IA pede para você entrar com o ${esc(either(sites))} e passa a enxergar os mesmos repositórios privados da sua conta.</p>` : ''}
      <p>Depois é só pedir, por exemplo: <i>"Use o StructCraft para achar os ciclos de expressjs/express e propor o corte mais barato."</i></p>`
          : `<p>Disponível quando o serviço online estiver publicado.</p>`
      }
    </div>
  </div>
</div>
</section>

<section class="band raised">
<div class="wrap">
  <h2>O que ele mostra</h2>
  <div class="what">
    <div><h3>Ciclos em qualquer nível</h3><p>Entre arquivos, pastas e repositórios, com o corte mais barato sugerido para desfazer cada um.</p></div>
    <div><h3>Camadas e regras</h3><p>Declare camadas e dependências proibidas no <code>structcraft.yml</code> e veja cada violação com arquivo e linha.</p></div>
    <div><h3>Simulação</h3><p>Mova, renomeie, mescle ou corte dependências num modelo virtual e compare ciclos, violações e excesso antes de mexer no código.</p></div>
  </div>
  ${o.demoUrl ? `<p style="margin-top:20px"><a class="btn ghost" href="${esc(o.demoUrl)}">Abrir a demonstração interativa</a></p>` : ''}
</div>
</section>

<div class="wrap">
<footer>
  StructCraft é open source (MIT ou Apache-2.0). Reimplementação independente, baseada em conceitos publicados: matriz de dependências, levelização e componentes fortemente conexos. <a href="${esc(o.repoUrl)}">Código no GitHub</a>. <a href="${esc(o.privacyUrl ?? '/privacy')}">Privacidade</a>.
</footer>
</div>
<script>
{
  const form = document.getElementById('analyze');
  const input = document.getElementById('repo');
  const err = document.getElementById('err');
  const service = ${JSON.stringify(service)};
  const go = (value) => {
    const text = (value || '').trim().replace(/\\/+$/, '');
    const m = /^(?:https?:\\/\\/)?(?:www\\.)?github\\.com\\/([^\\/\\s]+)\\/([^\\/\\s#?]+?)(?:\\.git)?(?:\\/tree\\/([^\\s#?]+))?$/i.exec(text) || /^([^\\/\\s]+)\\/([^\\/\\s]+)$/.exec(text);
    if (!m) { if (err) err.textContent = 'Informe "dono/repo" ou a URL de um repositório público do GitHub.'; return; }
    const ref = m[3] ? '?ref=' + encodeURIComponent(m[3]) : '';
    location.href = service + '/r/' + encodeURIComponent(m[1]) + '/' + encodeURIComponent(m[2].replace(/\\.git$/, '')) + ref;
  };
  if (form && input) {
    form.addEventListener('submit', (e) => { e.preventDefault(); go(input.value); });
    for (const b of document.querySelectorAll('[data-repo]')) b.addEventListener('click', () => { input.value = b.dataset.repo; go(b.dataset.repo); });
  }
  for (const b of document.querySelectorAll('[data-copy]')) {
    b.addEventListener('click', () => {
      const el = document.getElementById(b.dataset.copy);
      if (!el) return;
      navigator.clipboard.writeText(el.textContent.trim()).then(() => { b.textContent = 'Copiado'; }, () => {});
    });
  }
}
</script>
</body>
</html>
`;
}

/** Tela de espera: chama /api/analyze e, quando termina, abre a interface. */
export function renderLoading(slug: string, viewPath: string, apiPath: string): string {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Analisando ${esc(slug)} — StructCraft</title>
${faviconLinks()}
<style>
:root{color-scheme:light dark;--bg:light-dark(#eceFea,#161c1f);--ink:light-dark(#1f2b30,#e8ece8);--graphite:light-dark(#5d6b70,#a7b3b5);--cinnabar:light-dark(#b3302a,#ef7a72);--select:light-dark(#30408f,#8c9cf0)}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);font:18px/1.5 'Barlow Semi Condensed','Arial Narrow',system-ui,sans-serif}
main{max-width:34rem;padding:24px}
h1{font-size:30px;line-height:1.1;margin:0 0 10px;font-weight:600}
p{color:var(--graphite)}
.bar{height:6px;background:color-mix(in srgb,var(--graphite) 25%,transparent);border-radius:3px;overflow:hidden;margin:18px 0}
.bar i{display:block;height:100%;width:35%;background:var(--select);animation:slide 1.4s ease-in-out infinite}
@keyframes slide{0%{transform:translateX(-100%)}100%{transform:translateX(300%)}}
@media(prefers-reduced-motion:reduce){.bar i{animation:none;width:100%;opacity:.4}}
.err{color:var(--cinnabar)}
a{color:var(--select)}
</style>
</head>
<body>
<main>
  <h1>Analisando ${esc(slug)}</h1>
  <div class="bar" id="bar"><i></i></div>
  <p id="msg">Clonando o repositório e montando o grafo de dependências. Repos médios levam de 10 a 60 segundos.</p>
  <p><a href="/">Voltar</a></p>
</main>
<script>
{
  const msg = document.getElementById('msg');
  fetch(${JSON.stringify(apiPath)}, { headers: { 'x-structcraft': '1' } })
    .then(async (res) => {
      const body = await res.json().catch(() => ({}));
      if (res.ok) { location.replace(${JSON.stringify(viewPath)}); return; }
      document.getElementById('bar').remove();
      msg.className = 'err';
      msg.textContent = body.error || 'Não foi possível analisar este repositório.';
    })
    .catch(() => { msg.className = 'err'; msg.textContent = 'Falha de conexão com o servidor. Tente de novo.'; });
}
</script>
</body>
</html>
`;
}
