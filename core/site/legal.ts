/**
 * Política de privacidade e termos de uso do StructCraft. Servidas pelo `structcraft serve`
 * e publicadas no GitHub Pages, nos mesmos caminhos relativos (privacidade.html, termos.html).
 * Bilíngues: português primeiro, inglês depois (para revisores de diretórios de apps).
 */

/** Data em que o texto atual passou a valer. Atualize junto com qualquer mudança no conteúdo. */
export const LEGAL_EFFECTIVE_DATE = '2026-12-02';

export interface LegalOptions {
  repoUrl: string;
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function page(title: string, lang: string, body: string): string {
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
:root{color-scheme:light dark;--bg:light-dark(#eceFea,#161c1f);--ink:light-dark(#1f2b30,#e8ece8);--graphite:light-dark(#5d6b70,#a7b3b5);--rule:light-dark(#c9d0c9,#3a464b);--select:light-dark(#30408f,#8c9cf0)}
body{margin:0;background:var(--bg);color:var(--ink);font:17px/1.6 'Barlow Semi Condensed','Arial Narrow',system-ui,sans-serif}
main{max-width:760px;margin:0 auto;padding:40px 16px 56px}
h1{font-size:2rem;line-height:1.2;margin:0 0 4px}
h2{font-size:1.25rem;margin:32px 0 8px}
h3{font-size:1.05rem;margin:20px 0 6px}
p,li{color:var(--ink)}
.meta{color:var(--graphite);margin:0 0 24px}
a{color:var(--select)}
hr{border:0;border-top:1px solid var(--rule);margin:48px 0 32px}
code{font-family:ui-monospace,'Cascadia Code',Consolas,monospace;font-size:.9em;overflow-wrap:anywhere}
</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`;
}

/** Política de privacidade (privacidade.html). */
export function renderPrivacy(o: LegalOptions): string {
  const repo = esc(o.repoUrl);
  const issues = `${repo}/issues`;
  return page(
    'StructCraft · Política de privacidade / Privacy policy',
    'pt-BR',
    `<h1>Política de privacidade</h1>
<p class="meta">StructCraft · em vigor desde ${LEGAL_EFFECTIVE_DATE} · <a href="#en">English below</a></p>

<p>O StructCraft é uma ferramenta open source que analisa a estrutura de código TypeScript e JavaScript. Ele não tem contas, não usa cookies nem rastreamento e não vende nem compartilha dados.</p>

<h2>Uso local</h2>
<p>A linha de comando, o servidor MCP local (<code>npx structcraft mcp</code>), a extensão do VS Code, o app de desktop e a GitHub Action rodam na sua máquina ou no seu runner de CI. O código analisado e os resultados ficam lá: o StructCraft não envia nada para servidores do projeto.</p>

<h2>Serviço online e app no ChatGPT</h2>
<p>O serviço online (incluindo o MCP remoto em <code>/mcp</code>, usado pelo app no ChatGPT) analisa apenas repositórios <strong>públicos</strong> do GitHub.</p>
<ul>
<li><strong>O que recebemos:</strong> o nome do repositório público (por exemplo, <code>dono/repo</code>) e os parâmetros da análise pedida, como IDs de módulos ou regras. Não recebemos o texto da sua conversa.</li>
<li><strong>O que fazemos:</strong> clonamos o repositório público do GitHub numa pasta temporária, analisamos e devolvemos o resultado. O código não é executado.</li>
<li><strong>Por quanto tempo:</strong> a análise fica em cache na memória e em disco temporário por até 30 minutos (no máximo alguns repositórios ao mesmo tempo) e depois é apagada. Reiniciar o serviço apaga tudo.</li>
<li><strong>Endereço IP:</strong> usado só em memória para limitar o número de análises novas por hora. Não é gravado nem associado a nenhuma outra informação.</li>
<li><strong>Registros:</strong> o StructCraft não grava registros de pedidos. O provedor de hospedagem (Render) pode manter registros técnicos de acesso conforme a própria política.</li>
<li><strong>Terceiros:</strong> o clone é feito no GitHub. Quando você usa o app no ChatGPT, os resultados passam a fazer parte da sua conversa e seguem a política de privacidade da OpenAI.</li>
</ul>
<p>Repositórios privados não funcionam no serviço online. Para analisá-los, use o modo local, em que nada sai da sua máquina.</p>

<h2>Dados pessoais</h2>
<p>Não pedimos nem guardamos dados pessoais. Se um repositório público contiver dados pessoais no código ou nos nomes de arquivos, eles podem aparecer nos resultados enquanto a análise estiver em cache.</p>

<h2>Contato</h2>
<p>Dúvidas ou pedidos sobre privacidade: abra uma issue em <a href="${issues}">${issues}</a>.</p>

<h2>Mudanças</h2>
<p>Mudanças nesta política são publicadas nesta página, com a nova data de vigência, e ficam registradas no histórico do repositório.</p>

<hr>

<h1 id="en">Privacy policy</h1>
<p class="meta">StructCraft · effective ${LEGAL_EFFECTIVE_DATE}</p>

<p>StructCraft is an open source tool that analyzes the structure of TypeScript and JavaScript code. It has no accounts, uses no cookies or tracking, and does not sell or share data.</p>

<h2>Local use</h2>
<p>The command line, the local MCP server (<code>npx structcraft mcp</code>), the VS Code extension, the desktop app and the GitHub Action run on your machine or CI runner. The analyzed code and the results stay there: StructCraft sends nothing to project servers.</p>

<h2>Online service and ChatGPT app</h2>
<p>The online service (including the remote MCP endpoint at <code>/mcp</code>, used by the ChatGPT app) analyzes <strong>public</strong> GitHub repositories only.</p>
<ul>
<li><strong>What we receive:</strong> the public repository name (for example, <code>owner/repo</code>) and the parameters of the requested analysis, such as module IDs or rules. We do not receive the text of your conversation.</li>
<li><strong>What we do:</strong> we clone the public repository from GitHub into a temporary folder, analyze it and return the result. The code is never executed.</li>
<li><strong>Retention:</strong> the analysis is cached in memory and temporary disk for up to 30 minutes (a handful of repositories at a time) and then deleted. Restarting the service deletes everything.</li>
<li><strong>IP address:</strong> used in memory only, to limit new analyses per hour. It is not stored or linked to any other information.</li>
<li><strong>Logs:</strong> StructCraft does not log requests. The hosting provider (Render) may keep technical access logs under its own policy.</li>
<li><strong>Third parties:</strong> repositories are cloned from GitHub. When you use the ChatGPT app, results become part of your conversation and are governed by OpenAI's privacy policy.</li>
</ul>
<p>Private repositories do not work in the online service. To analyze them, use local mode, where nothing leaves your machine.</p>

<h2>Personal data</h2>
<p>We do not ask for or store personal data. If a public repository contains personal data in its code or file names, it may appear in results while the analysis is cached.</p>

<h2>Contact</h2>
<p>Privacy questions or requests: open an issue at <a href="${issues}">${issues}</a>.</p>

<h2>Changes</h2>
<p>Changes to this policy are published on this page with a new effective date and are recorded in the repository history.</p>
`,
  );
}

/** Termos de uso (termos.html). */
export function renderTerms(o: LegalOptions): string {
  const repo = esc(o.repoUrl);
  const issues = `${repo}/issues`;
  return page(
    'StructCraft · Termos de uso / Terms of use',
    'pt-BR',
    `<h1>Termos de uso</h1>
<p class="meta">StructCraft · em vigor desde ${LEGAL_EFFECTIVE_DATE} · <a href="#en">English below</a></p>

<p>O StructCraft é software livre, distribuído sob a licença MIT ou Apache-2.0, à sua escolha. O código e as licenças estão em <a href="${repo}">${repo}</a>.</p>

<h2>Serviço online e app no ChatGPT</h2>
<ul>
<li>O serviço é gratuito, oferecido no estado em que se encontra, sem garantia de disponibilidade, desempenho ou exatidão dos resultados.</li>
<li>Use-o apenas com repositórios públicos que você tenha o direito de analisar. Respeite os termos do GitHub.</li>
<li>Há limites de uso (por exemplo, tamanho do repositório e análises novas por hora) para manter o serviço disponível para todos. Não tente contorná-los nem sobrecarregar o serviço.</li>
<li>O serviço pode mudar, ficar fora do ar ou ser encerrado a qualquer momento. O modo local continua disponível pelo código aberto.</li>
<li>Os resultados são uma análise automática da estrutura do código e não substituem a revisão de uma pessoa.</li>
</ul>

<h2>Responsabilidade</h2>
<p>Na extensão permitida pela lei, os autores não respondem por danos decorrentes do uso do StructCraft, conforme as licenças MIT e Apache-2.0.</p>

<h2>Contato</h2>
<p>Abra uma issue em <a href="${issues}">${issues}</a>.</p>

<hr>

<h1 id="en">Terms of use</h1>
<p class="meta">StructCraft · effective ${LEGAL_EFFECTIVE_DATE}</p>

<p>StructCraft is free software, released under the MIT or Apache-2.0 license, at your option. The code and licenses are at <a href="${repo}">${repo}</a>.</p>

<h2>Online service and ChatGPT app</h2>
<ul>
<li>The service is free and provided as is, with no guarantee of availability, performance or accuracy of results.</li>
<li>Use it only with public repositories you have the right to analyze, and follow GitHub's terms.</li>
<li>Usage limits apply (for example, repository size and new analyses per hour) to keep the service available to everyone. Do not try to bypass them or overload the service.</li>
<li>The service may change, go offline or be discontinued at any time. Local mode remains available through the open source code.</li>
<li>Results are an automated analysis of code structure and do not replace human review.</li>
</ul>

<h2>Liability</h2>
<p>To the extent permitted by law, the authors are not liable for damages arising from the use of StructCraft, as set out in the MIT and Apache-2.0 licenses.</p>

<h2>Contact</h2>
<p>Open an issue at <a href="${issues}">${issues}</a>.</p>
`,
  );
}
