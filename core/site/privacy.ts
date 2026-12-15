/**
 * Política de privacidade do modo online (structcraft.dev/privacy). Em inglês, porque é a URL
 * informada nas listagens (GitHub Marketplace e diretórios), que são em inglês. O texto descreve
 * o que o código faz hoje: ao mudar login, armazenamento, cookies ou retenção, atualize aqui e a
 * data de vigência.
 */

import { faviconLinks } from './icons.js';

export interface PrivacyOptions {
  repoUrl: string;
  /** Link para a página inicial. Padrão `/`; no site estático, `index.html`. */
  homeUrl?: string;
  /** Onde ficam os ícones. Padrão `/`; `''` = relativo (site estático). */
  assetBase?: string;
}

/** Data de vigência da versão atual da política. */
export const PRIVACY_EFFECTIVE_DATE = 'December 15, 2026';

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function renderPrivacy(o: PrivacyOptions): string {
  const repo = esc(o.repoUrl.replace(/\/$/, ''));
  const home = esc(o.homeUrl ?? '/');
  const issues = `${repo}/issues`;
  const history = `${repo}/commits/main/core/site/privacy.ts`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Privacy Policy — StructCraft</title>
<meta name="description" content="How the StructCraft online service at structcraft.dev handles your data and your code." />
${faviconLinks(o.assetBase)}
<style>
:root{color-scheme:light dark;--bg:light-dark(#eceFea,#161c1f);--raised:light-dark(#f6f7f4,#1f272b);--rule:light-dark(#c9d0c9,#3a464b);--ink:light-dark(#1f2b30,#e8ece8);--graphite:light-dark(#5d6b70,#a7b3b5);--select:light-dark(#30408f,#8c9cf0)}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:17px/1.6 'Barlow Semi Condensed','Arial Narrow',system-ui,sans-serif}
a{color:var(--select)}
:focus-visible{outline:2px solid var(--select);outline-offset:2px}
.wrap{max-width:780px;margin:0 auto;padding:0 max(4vw,16px)}
header.top{display:flex;align-items:center;gap:1.2rem;padding:14px 0;flex-wrap:wrap;border-bottom:1px solid var(--rule)}
header.top a.brand{color:var(--ink);text-decoration:none;font-weight:600;font-size:20px}
header.top nav{margin-left:auto;display:flex;gap:1.1rem}
header.top nav a{color:var(--ink);text-decoration:none}
header.top nav a:hover{text-decoration:underline}
h1{font-size:clamp(32px,4vw,44px);line-height:1.1;margin:32px 0 6px;font-weight:600}
.meta{color:var(--graphite);margin:0 0 20px}
.summary{background:var(--raised);border:1px solid var(--rule);border-radius:6px;padding:14px 18px;margin:0 0 8px}
.summary ul{margin:.3rem 0}
h2{font-size:24px;line-height:1.2;margin:32px 0 8px;font-weight:600}
h3{font-size:19px;margin:18px 0 4px;font-weight:600}
p{margin:.5rem 0}
ul{padding-left:1.2rem;margin:.4rem 0}
li{margin:.3rem 0}
code{font-family:ui-monospace,'Cascadia Code',Consolas,monospace;font-size:.88em;overflow-wrap:anywhere}
footer{margin-top:40px;padding:24px 0 40px;color:var(--graphite);font-size:15px;border-top:1px solid var(--rule)}
</style>
</head>
<body>
<div class="wrap">
<header class="top">
  <a class="brand" href="${home}">StructCraft</a>
  <nav aria-label="Site"><a href="${home}">Home</a><a href="${repo}">GitHub</a></nav>
</header>

<main>
<h1>Privacy Policy</h1>
<p class="meta">Effective ${PRIVACY_EFFECTIVE_DATE}</p>

<div class="summary">
  <p><b>In short</b></p>
  <ul>
    <li>Your source code is downloaded only to run an analysis and is deleted as soon as the analysis ends. It is never stored.</li>
    <li>We keep the analysis result (dependency graph and metrics, no file contents) and the minimum needed to sign you in.</li>
    <li>We do not ask for your email or password, we do not use analytics or advertising cookies, and we do not sell or share your data.</li>
    <li>Your code and results are not used to train AI models.</li>
  </ul>
</div>

<h2>Who we are and what this covers</h2>
<p>StructCraft is an open source tool for analyzing the architecture of TypeScript and JavaScript code. It is maintained by Vinícius Roggia Gomes, who is responsible for this service and for this policy.</p>
<p>This policy covers the online service at <a href="https://structcraft.dev">structcraft.dev</a>: the website, the sign-in, the account page (<i>Minha conta</i>), the MCP endpoint at <code>structcraft.dev/mcp</code> and the GitHub App named "structcraft".</p>
<p>It does not cover running StructCraft on your own computer (the command line tool, the desktop app, the VS Code extension or the local MCP server). Those run the analysis on your machine and do not send your code or results to us.</p>

<h2>What we collect</h2>
<h3>When you analyze a public repository without signing in</h3>
<ul>
  <li>The name of the repository (and branch, if you choose one) you asked us to analyze.</li>
  <li>The analysis result, which is shared with anyone who analyzes the same public repository.</li>
</ul>
<h3>When you sign in with GitHub or GitLab</h3>
<ul>
  <li>Your numeric user id and username on GitHub or GitLab, to link your sign-in to a StructCraft account.</li>
  <li>The access and refresh tokens that GitHub or GitLab give us, so we can read the repositories you allow. They are encrypted with a dedicated key before being stored and are never written to logs or URLs.</li>
  <li>A random account id and the date the account was created.</li>
  <li>Tokens we issue to your browser session and to AI clients you connect through MCP. We store only a hash of each token, never the token itself.</li>
  <li>The results of the analyses you run, kept in your account and never shown to other people.</li>
</ul>
<p>We do not collect your email address, your name, your password or any payment information.</p>
<h3>What an analysis result contains</h3>
<p>The repository name, branch and commit id; the dependency graph (paths of files and folders, names of code symbols and the imports between them); metrics such as cycles and layer violations; the contents of a <code>structcraft.yml</code> configuration file and of a StructCraft baseline file, if the repository has them; and the number of files analyzed. It does not contain the contents of your source files.</p>
<h3>Technical data</h3>
<ul>
  <li>Service logs with errors, timings and usage counts (for example, how many analyses ran). They do not contain your code or your tokens.</li>
  <li>Your IP address is used in memory to limit how many new analyses can be started per hour. Our application does not write it to logs or to the database.</li>
</ul>

<h2>How your code is handled</h2>
<p>To analyze a repository, the service makes a copy of it in the temporary storage of an isolated analysis job, using read-only access. The Git history is removed right after the copy is made, the files are scanned to build the dependency graph, and the whole copy is deleted when the job ends, whether it succeeds or fails. Your code is never stored, never sent to anyone else and never used to train AI models. StructCraft does not send your code to any AI model.</p>
<p>When you connect an AI assistant (such as Claude) to the MCP endpoint, the assistant receives the analysis results you ask for. What happens to them there is governed by that assistant's own terms and privacy policy.</p>

<h2>Access to your repositories</h2>
<ul>
  <li><b>GitHub:</b> through the "structcraft" GitHub App, with read-only permission to repository contents and metadata, and only for the repositories you select when installing it. You can change that selection or uninstall the app at any time in your GitHub settings, under Applications.</li>
  <li><b>GitLab (gitlab.com):</b> through OAuth with read-only scopes (<code>read_user</code>, <code>read_api</code>, <code>read_repository</code>). You can revoke it at any time in your GitLab user settings, under Applications.</li>
</ul>
<p>Before showing a stored result, the service checks that your account can still read the repository.</p>

<h2>Cookies</h2>
<p>We use only the cookies needed for signing in. They are HTTP-only and sent only over HTTPS:</p>
<ul>
  <li><code>__Host-sc_login</code>: protects the sign-in flow against forgery. It lasts up to 15 minutes.</li>
  <li><code>__Host-sc_session</code>: keeps you signed in on the account page. It lasts 12 hours, or until you sign out.</li>
</ul>
<p>We do not use analytics, tracking or advertising cookies.</p>

<h2>Where data is stored and how it is protected</h2>
<p>The service runs on Amazon Web Services (AWS) in the us-east-1 region, in the United States. Analysis results, account records and temporary sign-in data are encrypted at rest with an AWS KMS key, and all traffic to structcraft.dev uses HTTPS. Storage of results is not publicly accessible.</p>

<h2>How long we keep data</h2>
<ul>
  <li><b>Source code:</b> deleted when each analysis ends.</li>
  <li><b>Results of public repositories analyzed without signing in:</b> up to 7 days.</li>
  <li><b>Error messages from failed analyses:</b> up to 1 day.</li>
  <li><b>Results in your account:</b> until you ask us to delete them. Analyzing the same repository and branch again replaces the previous result.</li>
  <li><b>Your account and its encrypted tokens:</b> until you ask us to delete them.</li>
  <li><b>Sessions and tokens:</b> browser sessions last 12 hours; tokens issued to AI clients last 1 hour, and their refresh tokens 30 days; temporary sign-in data, up to 15 minutes.</li>
  <li><b>Service logs:</b> 30 days.</li>
  <li><b>Backups:</b> the account database keeps a point-in-time backup, so deleted account data can remain in backups for up to 35 days.</li>
</ul>

<h2>Who we share data with</h2>
<p>We do not sell your data and we do not share it for advertising. Your data is processed only by the services needed to run StructCraft:</p>
<ul>
  <li><b>Amazon Web Services:</b> hosting, storage, encryption keys and logs.</li>
  <li><b>GitHub and GitLab:</b> sign-in and read-only access to the repositories you allow, under their own privacy policies.</li>
  <li><b>Google Fonts:</b> the home page loads its font from Google, so your browser sends your IP address to Google when it opens that page.</li>
</ul>
<p>We may disclose data if required by law.</p>

<h2>Your choices and rights</h2>
<ul>
  <li><b>Stop access:</b> uninstall the GitHub App or revoke the GitLab application, as described above. StructCraft then can no longer read your repositories.</li>
  <li><b>Sign out:</b> use the sign-out button (<i>Sair</i>) on the account page to end your browser session.</li>
  <li><b>Access or delete your data:</b> open an issue on the <a href="${issues}">StructCraft repository</a> from the GitHub account you use with StructCraft, asking for a copy or for deletion of your account and results. Issues are public, so include only your username and the request. If you use only GitLab, say so in the issue and we will agree on a way to confirm your GitLab account. We delete your account, its tokens and its results, and confirm in the issue.</li>
</ul>
<p>Depending on where you live, you may have other rights over your data, such as correcting it or objecting to its use. You can exercise them the same way.</p>

<h2>Security</h2>
<p>To report a security problem, open an issue on the <a href="${issues}">repository</a> asking for a private contact, without describing the problem publicly. The source code of the service is public at <a href="${repo}">${repo.replace(/^https:\/\//, '')}</a>, so anyone can check what it does with your data.</p>

<h2>Changes to this policy</h2>
<p>When this policy changes, we update the effective date above. Every past version is in the <a href="${history}">history of this page in the repository</a>.</p>

<h2>Contact</h2>
<p>Vinícius Roggia Gomes, through the <a href="${issues}">issues of the StructCraft repository</a>.</p>
</main>

<footer>StructCraft is open source (MIT or Apache-2.0). <a href="${home}">Back to the home page</a>.</footer>
</div>
</body>
</html>
`;
}
