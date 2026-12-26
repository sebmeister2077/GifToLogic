import { useEffect } from "react";
import type { ReactNode } from "react";
import { REPO_URL, SITE_URL, IN_GAME_MOD_URL } from "./About";

const UPDATED = "20 December 2026";
const ISSUES_URL = `${REPO_URL}/issues`;
const ANALYTICS_DOC_URL = `${REPO_URL}/blob/main/docs/analytics.md`;

interface LegalPage {
	title: string;
	description: string;
	body: () => ReactNode;
}

export const LEGAL_PAGES: Record<string, LegalPage> = {
	"/privacy": {
		title: "Privacy Policy",
		description:
			"What GifToLogic does with the files you upload and the little data it processes: no accounts, no cookies, no tracking.",
		body: PrivacyPolicy,
	},
	"/terms": {
		title: "Terms of Use",
		description: "The terms for using the free GifToLogic website, server and in-game mod.",
		body: TermsOfUse,
	},
};

export function legalPageFor(pathname: string): LegalPage | null {
	return LEGAL_PAGES[pathname.replace(/\/+$/, "").toLowerCase()] ?? null;
}

export function LegalPageView({ page }: { page: LegalPage }) {
	useEffect(() => {
		document.title = `${page.title} – GifToLogic`;
		document.querySelector('meta[name="description"]')?.setAttribute("content", page.description);
		const path = Object.keys(LEGAL_PAGES).find((key) => LEGAL_PAGES[key] === page) ?? "/";
		document.querySelector('link[rel="canonical"]')?.setAttribute("href", `${SITE_URL}${path}`);
	}, [page]);

	const Body = page.body;
	return (
		<div className="app">
			<header>
				<h1>
					<a href="/" className="home-link">
						<img src="/logo.svg" alt="" className="logo" width="40" height="40" />
						GifToLogic
					</a>
				</h1>
				<p>
					<a href="/">← Back to the converter</a>
				</p>
			</header>
			<main>
				<article className="panel about legal">
					<h2>{page.title}</h2>
					<p className="updated">Last updated: {UPDATED}</p>
					<Body />
				</article>
			</main>
			<LegalFooter />
		</div>
	);
}

export function LegalFooter({ children }: { children?: ReactNode }) {
	return (
		<footer>
			<a href={REPO_URL}>GitHub</a> · <a href={`${IN_GAME_MOD_URL}`}>In-game mod</a> ·{" "}
			<a href="/privacy">Privacy</a> · <a href="/terms">Terms</a> · {children}
		</footer>
	);
}

function PrivacyPolicy() {
	return (
		<>
			<p>
				GifToLogic is a free, open-source hobby project. It has no accounts, no ads and no cookies,
				and it does not track you. This policy explains the little data it does handle and why. It
				covers this website ({SITE_URL.replace("https://", "")}), the GifToLogic server that does the
				conversions, and the in-game mod when it uses that server. If you point the mod at someone
				else's server, that server's operator is responsible for it.
			</p>

			<h3>Who is responsible</h3>
			<p>
				GifToLogic is run by its maintainer, the owner of the <a href={REPO_URL}>GitHub repository</a>
				, based in Romania. For questions or requests about your data, open an issue on{" "}
				<a href={ISSUES_URL}>GitHub</a>. If your request involves personal details, don't post them in
				the issue: say you need to talk privately and we will arrange a private channel.
			</p>

			<h3>Files you upload</h3>
			<p>
				To convert a file, it is sent to the GifToLogic server together with its file name and the
				settings you chose (including the schematic name). The server uses them only to make your
				schematic and the preview. The uploaded file is deleted about 15 minutes after upload, and the
				conversion result about 15 minutes after it is finished. Files are not looked at, shared,
				published, kept in backups or used to train anything.
			</p>
			<p>
				If a file shows people or other personal information, you are responsible for having the right
				to use it. Don't upload pictures of other people without their permission.
			</p>

			<h3>Anonymous usage statistics</h3>
			<p>
				The server sends anonymous usage events to PostHog, so we can see how much the service is used
				and what goes wrong. They contain things like the file type, size, dimensions and frame count,
				the main settings, the result (processor count, run time, errors) and whether the website or
				the mod (and which version) was used. They never contain file contents, file names, schematic
				names, IP addresses, locations or any user or device identifier. Each event has a random ID,
				so events can't be linked to each other or to you. The full list is in{" "}
				<a href={ANALYTICS_DOC_URL}>docs/analytics.md</a>. The website itself has no analytics
				scripts.
			</p>

			<h3>IP addresses and technical data</h3>
			<p>
				Like every website, our hosting providers receive your IP address, browser type and the
				requested page when you connect, because that is needed to deliver it. They may keep this in
				their own short-lived logs for security and operations, under their own policies. The
				GifToLogic server does not write IP addresses to its logs or send them anywhere; it may hold
				one in memory for about a minute to apply rate limits that keep the free service usable for
				everyone.
			</p>

			<h3>Stored on your device</h3>
			<p>
				The website saves your converter settings in your browser's local storage, so they are still
				there next time. This never leaves your device except when you start a conversion, and you can
				remove it by clearing this site's data in your browser. The mod saves its settings and the
				server address in Mindustry's settings. Neither uses cookies.
			</p>

			<h3>Legal basis</h3>
			<p>
				Under the GDPR, we process uploads to provide the conversion you ask for (Art. 6(1)(b)).
				Hosting logs and rate limits are based on our legitimate interest in running a secure and
				reliable service (Art. 6(1)(f)). The usage statistics are anonymous and are not personal data.
			</p>

			<h3>Service providers</h3>
			<ul>
				<li>
					<b>Vercel Inc.</b> hosts the website.
				</li>
				<li>
					<b>Render Services, Inc.</b> hosts the conversion server.
				</li>
				<li>
					<b>PostHog Inc.</b> stores the anonymous usage statistics.
				</li>
				<li>
					<b>GitHub, Inc.</b> hosts the source code, the issue tracker and the mod downloads. Its
					own privacy statement applies there.
				</li>
			</ul>
			<p>
				These providers may process data in the United States. Where they handle personal data from
				the EU, they do so under the EU–US Data Privacy Framework or the European Commission's
				Standard Contractual Clauses. We don't sell or share data with anyone else.
			</p>

			<h3>Your rights</h3>
			<p>
				If you are in the EU or EEA, you have the right to access, correct or delete your personal
				data, to restrict or object to its processing, and to data portability. In practice, we keep
				nothing that can be linked to you once your files expire. You can also complain to a data
				protection authority, in Romania the{" "}
				<a href="https://www.dataprotection.ro/">
					National Supervisory Authority for Personal Data Processing (ANSPDCP)
				</a>
				, or the one where you live.
			</p>

			<h3>Children</h3>
			<p>
				GifToLogic has no sign-up and doesn't ask for personal information, so it can be used without
				sharing any. Children should not upload pictures of themselves or others.
			</p>

			<h3>Changes</h3>
			<p>
				If this policy changes, the date above is updated. Every past version is in the{" "}
				<a href={REPO_URL}>repository history</a>.
			</p>
		</>
	);
}

function TermsOfUse() {
	return (
		<>
			<p>
				These terms apply when you use the GifToLogic website, its server (directly or through the
				API) or the in-game mod with that server. By using them, you agree to these terms. If you
				don't agree, please don't use the service.
			</p>

			<h3>The service</h3>
			<p>
				GifToLogic is a free hobby project that converts GIFs, videos and pictures into Mindustry
				schematics. It is provided as it is, with limits on file size, frames and request rate. The
				server may take a while to wake up, may be busy or unavailable, and we may change, limit or
				stop the service at any time without notice.
			</p>

			<h3>Your files and schematics</h3>
			<ul>
				<li>
					You must own the files you upload or have permission to use them, and uploading them must
					not break any law or anyone's rights.
				</li>
				<li>
					Don't upload illegal content, content that infringes copyright or other rights, or
					pictures of other people without their permission.
				</li>
				<li>
					You keep all rights to your files and to the schematics made from them. You only allow us
					to process them as needed to do the conversion, as described in the{" "}
					<a href="/privacy">Privacy Policy</a>.
				</li>
				<li>
					You are responsible for what you build and share with the schematics, including following
					the rules of any multiplayer server you play on.
				</li>
			</ul>

			<h3>Acceptable use</h3>
			<p>
				Don't try to overload, attack, break or get around the limits of the service, upload malware,
				or use it in a way that makes it worse for others. Using the API from your own scripts or
				tools is fine, as long as you stay within the rate limits.
			</p>

			<h3>Open source and trademarks</h3>
			<p>
				The source code is published on <a href={REPO_URL}>GitHub</a> under the{" "}
				<a href={`${REPO_URL}/blob/main/LICENSE`}>GNU Affero General Public License v3.0 or later</a>,
				and you can host your own server. If you run a modified version as a service, that licence
				requires you to offer its source code to your users. These terms only cover the service we
				run. GifToLogic is not affiliated with or endorsed by Anuken or Mindustry; Mindustry is the
				property of its owners.
			</p>

			<h3>No warranty</h3>
			<p>
				The service and the schematics it makes are provided "as is", without warranties of any kind.
				We do our best to keep them accurate, but we don't guarantee that the service is available or
				error-free, or that a schematic works, performs well or suits your purpose in every game
				version, map or server.
			</p>

			<h3>Liability</h3>
			<p>
				As far as the law allows, we are not liable for indirect or consequential damage, or for loss
				of data, saves or game progress, resulting from using the service. Nothing in these terms
				limits liability that cannot be limited by law, such as for intent or gross negligence, or
				takes away rights you have as a consumer.
			</p>

			<h3>Ending access</h3>
			<p>We may block requests or access that break these terms or put the service at risk.</p>

			<h3>Changes</h3>
			<p>
				We may update these terms. The date above shows the latest change, and every past version is
				in the <a href={REPO_URL}>repository history</a>. Using the service after a change means you
				accept the new terms.
			</p>

			<h3>Governing law</h3>
			<p>
				These terms are governed by the laws of Romania. If you are a consumer, you also keep the
				protection of the mandatory laws of the country where you live, and you may bring claims in
				its courts.
			</p>

			<h3>Contact</h3>
			<p>
				Questions about these terms: open an issue on <a href={ISSUES_URL}>GitHub</a>.
			</p>
		</>
	);
}
